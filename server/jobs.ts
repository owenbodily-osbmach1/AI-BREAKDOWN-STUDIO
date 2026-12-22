/**
 * jobs — the queue. One running job per video; different videos run side by side.
 *   queued → working|rendering → ready → accepted|rejected        needs_owner (frees the slot) → continue → queued
 *   any of these can end in failed or cancelled; retry puts the same job back in the queue.
 * The server runs the engine and the runner in its own process. Each child process they start is stored with its start
 * time, so Stop, and the next server after a crash, end exactly those processes.
 */
import fs from "node:fs";
import path from "node:path";
import type { Change, Experiment, Impact, Job, JobKind, Lock, Note, Overrides, VideoManifest } from "../shared/types.ts";
import { mates } from "../shared/units.ts";
import * as db from "./db.ts";
import { emit } from "./events.ts";
import { currentOf, getManifest, getVersion, rawManifest, realInside, setCurrent, versions } from "./manifest.ts";
import { buildAll, extOf, frameJpg } from "./media.ts";
import { isNotBuilt, mask, need, type Engine, type ModelInfo, type RunCtx, type RunResult } from "./modules.ts";
import { killJob, killTrees, sameProcess, trackSpawns, untracked, type Pid } from "./proc.ts";
import { DATA, HttpError, bad, newId, now, ofNote, overlaps, writeAtomic } from "./util.ts";

interface Live { ac: AbortController; pids: Pid[]; stopped: boolean; done: Promise<void>; wake: (() => void) | null }
const live = new Map<string, Live>(); // jobs with code running or waiting in this process
const active = new Map<string, string>(); // video → the job that holds its slot
let closing = false;
const STOP_WAIT_MS = 8000;

// ---- what the interface sees. Model names of an experiment stay hidden until a pick.
const blindExp = (e: Experiment): boolean => e.state !== "picked";
const jobBlind = (j: Job): boolean => { const e = db.getJobInput(j.id).experimentId; return !!e && blindExp(db.getExperiment(e)); };
export function publicJob(j: Job): Job { return jobBlind(j) ? { ...j, model: "hidden", log: [], steps: j.steps.map((s) => ({ name: s.name, state: s.state, ms: s.ms })), error: j.error && "One of the models failed. The names are shown after your pick." } : j; }
export function publicExperiment(e: Experiment): Experiment {
  return { ...e, arms: e.arms.map((a) => ({ ...a, ...(blindExp(e) ? { model: "hidden", promptKind: "hidden" as const, stepId: "" } : {}), output: a.outputKind === "audio" || a.outputKind === "stills" ? `/api/experiments/${e.id}/arms/${a.id}/output` : a.output })) };
}
/** After the pick: also what the fuller prompt added, and what the pick means in plain words. */
export async function shownExperiment(e: Experiment): Promise<Experiment> {
  const p = publicExperiment(e); if (blindExp(e)) return p;
  try { const r = await need("runner", "explainPick"); return { ...p, info: await r.experimentInfo!(e.id), explain: r.explainPick!(e) }; } catch (x) { if (isNotBuilt(x)) return p; throw x; }
}
const lastSent = new Map<string, number>(), pending = new Map<string, ReturnType<typeof setTimeout>>();
function announce(j: Job, force = true) { // progress lines can come many times a second: at most 5 job events a second
  const send = () => { clearTimeout(pending.get(j.id)); pending.delete(j.id); lastSent.set(j.id, Date.now()); try { emit("job", j.id, publicJob(db.getJob(j.id))); } catch { /* the database is closed */ } };
  if (force || Date.now() - (lastSent.get(j.id) ?? 0) > 200) send(); else if (!pending.has(j.id)) pending.set(j.id, setTimeout(send, 200));
}
function save(j: Job, force = true): Job { j.updatedAt = now(); db.saveJob(j); announce(j, force); return j; }
function log(id: string, line: string) {
  const text = `${new Date().toISOString().slice(11, 19)} ${line}`.slice(0, 2000), j = db.getJob(id); j.log = [...j.log, text].slice(-200); j.updatedAt = now(); db.saveJob(j);
  const f = path.join(DATA(), "jobs", id, "log.txt"); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, text + "\n");
  if (!jobBlind(j)) emit("log", id, text);
}
/** One row per step name: the engine draws and mixes at the same time, and a job makes a private copy twice, so a name can come back. Its time adds up.
 *  The engine's last report "Done" is no row of its own: its words go to the drawing row. */
function step(id: string, name: string, detail?: string) {
  const j = db.getJob(id), cur = j.steps.filter((s) => s.state === "doing").at(-1), t = Date.now();
  if (name === "Done") { if (cur) { cur.state = "done"; cur.ms = t - (startedAt.get(`${id}/${cur.name}`) ?? t); } const d = j.steps.find((x) => x.name === "Draw the changed parts"); if (d && detail) d.detail = detail; save(j, true); log(id, detail ? `Done: ${detail}` : "Done"); return; }
  let s = j.steps.find((x) => x.name === name && x.state !== "failed");
  const fresh = s !== cur || !s;
  if (fresh) { if (cur) { cur.state = "done"; cur.ms = t - (startedAt.get(`${id}/${cur.name}`) ?? t); } if (!s) j.steps.push((s = { name, state: "doing" })); startedAt.set(`${id}/${name}`, t - (s.state === "done" ? (s.ms ?? 0) : 0)); s.state = "doing"; }
  if (detail !== undefined) s!.detail = detail;
  save(j, fresh); if (fresh) log(id, detail ? `${name}: ${detail}` : name);
}
const startedAt = new Map<string, number>();
function endSteps(j: Job, state: "done" | "failed" | "waiting") { for (const s of j.steps) if (s.state === "doing") { s.state = state; s.ms = Date.now() - (startedAt.get(`${j.id}/${s.name}`) ?? Date.now()); } }
const noteStatus = (j: Job, status: Note["status"], only?: (n: Note) => boolean) => { for (const id of j.noteIds) { const n = db.findNote(id); if (n && n.jobId === j.id && (!only || only(n))) emit("notes", j.videoId, db.updateNote(id, { status })); } };

// ---- create
function add(kind: JobKind, videoId: string, base: string, input: db.JobInput, extra: Partial<Job> = {}): Job {
  const at = now(), j: Job = { id: newId("j"), videoId, kind, state: "queued", base, noteIds: [], steps: [], log: [], aiStepIds: [], changes: [], createdAt: at, updatedAt: at, ...extra };
  db.insertJob(j, { ...input, currentAtStart: currentOf(videoId).id }); announce(j); queueMicrotask(pump); return publicJob(j);
}
/** A second press of the same button (a double click) gets the job of the first press, not a second job and a second version.
 *  The interface sends the same "press" key with both: two requests without a key, or with other keys, are two jobs. */
const pressOf = (b: any) => (typeof b.press === "string" && b.press.length <= 200 ? b.press : undefined);
const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
function twin(kind: JobKind, videoId: string, base: string | null, same: (input: db.JobInput, j: Job) => boolean): Job | null {
  // a job that waits for the owner is not a press in flight: a new press (with their yes) is a new job
  for (const j of db.jobsIn("queued", "working", "rendering")) if (j.videoId === videoId && j.kind === kind && (base === null || j.base === base) && same(db.getJobInput(j.id), j)) return publicJob(j);
  return null;
}
const baseOf = (videoId: string, b: any): string => getVersion(videoId, b.base ?? null).id;
const editable = (videoId: string) => { if (!rawManifest(videoId).editable) throw new HttpError(409, "this video cannot be changed here yet: it has no build command that the Studio may run"); };
const GROUPS = ["captions", "graphics", "music", "gaps", "takes", "lines", "grade"];
export function checkOverrides(o: any): Overrides {
  if (!o || typeof o !== "object" || Array.isArray(o)) bad("overrides must be an object");
  for (const k of Object.keys(o)) if (!GROUPS.includes(k)) bad(`unknown override "${k}"`); if (!Object.keys(o).length) bad("there is no change");
  const walk = (v: any, d: number) => { if (d > 6) bad("overrides are nested too deep"); if (typeof v === "string" && v.length > 2000) bad("a text is too long"); if (v && typeof v === "object") for (const k of Object.keys(v)) { if (["__proto__", "constructor", "prototype"].includes(k)) bad("bad key"); walk(v[k], d + 1); } }; walk(o, 0);
  if (o.music?.file !== undefined && (typeof o.music.file !== "string" || !realInside(o.music.file) || !["mp3", "wav", "m4a", "ogg", "flac"].includes(extOf(o.music.file)))) bad("the music file must be an audio file in the project");
  return o;
}
export const impact = async (videoId: string, b: any): Promise<Impact> => { editable(videoId); const base = baseOf(videoId, b), ov = checkOverrides(b.overrides); return withLocks(videoId, await getManifest(videoId, base), ov, await (await need("engine", "impact")).impact(videoId, base, ov)); };
/** Locks the engine did not report are added here, so a wrong estimate cannot change a locked range without a question. */
function withLocks(videoId: string, m: VideoManifest, ov: Overrides, i: Impact): Impact {
  const hit = new Set(i.locksHit), line = (n: string) => m.script.find((l) => l.n === Number(n));
  for (const l of db.listLocks(videoId)) {
    if (l.kind === "picture") { if ([...i.composeFrames, ...i.renderFrames].some(([a, b]) => overlaps(a, b, l.f0, l.f1))) hit.add(l.id); continue; }
    const changed = [...Object.keys(ov.takes ?? {}), ...Object.keys(ov.lines ?? {})].map(line).some((x) => x && overlaps(x.f0, x.f1, l.f0, l.f1)), moved = Object.keys(ov.gaps ?? {}).map(line).some((x) => x && l.f1 > x.f0);
    if (changed || moved || (ov.music && (!l.target || l.target.startsWith("music")))) hit.add(l.id);
  }
  return { ...i, locksHit: [...hit] };
}
export async function edit(videoId: string, b: any): Promise<Job> { editable(videoId); const base = baseOf(videoId, b), overrides = checkOverrides(b.overrides); await need("engine", "applyOverrides"); const key = stable(overrides);
  return twin("edit", videoId, base, (i) => !!pressOf(b) && i.press === pressOf(b) && stable(i.overrides) === key) ?? add("edit", videoId, base, { overrides, confirm: b.confirm === true, press: pressOf(b) }); }
export async function takes(videoId: string, b: any): Promise<Job> {
  editable(videoId); const base = baseOf(videoId, b), m = await getManifest(videoId, base), n = b.n ?? 3; await need("engine", "makeTakes");
  if (!m.script.some((l) => l.n === b.line)) bad("no such script line"); if (!Number.isInteger(n) || n < 1 || n > 8) bad("n must be 1 to 8");
  if (b.text !== undefined && (typeof b.text !== "string" || !b.text.trim() || b.text.length > 2000)) bad("bad text"); if (b.engine !== undefined && typeof b.engine !== "string") bad("bad engine");
  if (b.engine && rawManifest(videoId).visibility !== "public") await model(videoId, b.engine, "tts"); // the voice too must be local; without a name the engine decides
  const opts = { text: b.text, engine: b.engine }; return twin("takes", videoId, base, (i) => !!pressOf(b) && i.press === pressOf(b) && i.line === b.line) ?? add("takes", videoId, base, { line: b.line, n, opts, press: pressOf(b) });
}
/** A private video never goes to a cloud model. A model the runner does not list counts as cloud. */
async function model(videoId: string, want: unknown, can: ModelInfo["can"][number] | null): Promise<string | undefined> {
  const { MODELS } = await need("runner", "MODELS"), priv = rawManifest(videoId).visibility !== "public";
  if (want === undefined || want === null || want === "") { const d = MODELS.find((m) => (!can || m.can.includes(can)) && (!priv || m.where !== "cloud")); if (!d) throw new HttpError(priv ? 403 : 409, priv ? "this video is private and there is no local model for this" : "there is no model for this"); return d.id; }
  const m = MODELS.find((x) => x.id === want); if (!m) return bad("unknown model"); if (can && !m.can.includes(can)) bad(`${m.label} cannot do this`);
  if (priv && m.where === "cloud") throw new HttpError(403, "this video is private: it cannot go to a cloud model"); return m.id;
}
export async function send(videoId: string, b: any): Promise<Job> {
  editable(videoId); const base = baseOf(videoId, b), ids: string[] = Array.isArray(b.noteIds) ? [...new Set(b.noteIds as string[])] : []; if (!ids.length) bad("choose at least one note"); await need("runner", "runNotes"); await need("engine", "buildFrom"); const md = await model(videoId, b.model, "code");
  const key = stable([...ids].sort()), again = twin("notes", videoId, base, (i, j) => !!pressOf(b) && i.press === pressOf(b) && stable([...j.noteIds].sort()) === key); if (again) return again;
  return db.transaction(() => {
    for (const id of ids) { const n = db.getNote(String(id)); if (n.videoId !== videoId) bad("this note is on another video"); if (["queued", "working"].includes(n.status)) throw new HttpError(409, "one of these notes is already in a job"); }
    const j = add("notes", videoId, base, { press: pressOf(b) }, { noteIds: ids, model: md }); for (const id of ids) emit("notes", videoId, db.updateNote(id, { jobId: j.id, status: "queued" })); return j;
  });
}
export async function rerun(stepId: string, b: any): Promise<Job> {
  const r = await need("runner", "rerun"), s = db.readStep(stepId); void r;
  const videoId = db.stepVideo(stepId) ?? (await import("./manifest.ts")).videoIds().find((v) => rawManifest(v).steps.some((x) => x.id === stepId)); if (!videoId) throw new HttpError(404, "this step belongs to no video");
  if (s.experimentId && blindExp(db.getExperiment(s.experimentId))) throw new HttpError(409, "pick a result in this test first");
  const change: Record<string, unknown> = {}; if (b.prompt !== undefined) change.prompt = typeof b.prompt === "string" && b.prompt.trim() ? b.prompt : bad("the prompt is empty"); if (b.params !== undefined) change.params = b.params && typeof b.params === "object" && !Array.isArray(b.params) ? b.params : bad("params must be an object");
  if (b.model !== undefined) change.model = await model(videoId, b.model, null);
  else if (rawManifest(videoId).visibility !== "public") await model(videoId, s.model, null).catch(() => { throw new HttpError(403, "this video is private and this step used a cloud model: choose a local model"); });
  const key = stable({ stepId, change }), again = twin("experiment", videoId, null, (i) => !!i.rerun && stable(i.rerun) === key); if (again) return again;
  return add("experiment", videoId, currentOf(videoId).id, { rerun: { stepId, change } }, { model: (change.model as string) ?? s.model });
}
export async function experiment(videoId: string, b: any): Promise<Experiment> {
  await need("runner", "startExperiment"); if (typeof b.target !== "string" || !b.target) bad("choose a part to test");
  const models = [...new Set<string>(Array.isArray(b.models) ? b.models : [])], prompts = [...new Set<"same" | "fuller">(Array.isArray(b.prompts) && b.prompts.length ? b.prompts : ["same"])];
  if (!models.length || models.length > 2) bad("choose 1 or 2 models"); if (!prompts.every((p) => p === "same" || p === "fuller")) bad("prompts must be same or fuller"); for (const m of models) await model(videoId, m, null);
  const e: Experiment = { id: newId("e"), videoId, target: b.target, base: baseOf(videoId, b), arms: [], state: "running", createdAt: now() };
  db.saveExperiment(e); add("experiment", videoId, e.base, { experimentId: e.id, models, prompts }); return publicExperiment(e);
}
export function pick(eid: string, b: any): Experiment {
  const e = db.getExperiment(eid); if (e.state !== "ready") throw new HttpError(409, e.state === "picked" ? "you already picked in this test" : "this test is still running");
  if (b.arm !== "none" && !e.arms.some((a) => a.id === b.arm)) bad("no such result");
  const role = (a: Experiment["arms"][number]) => { try { return db.readStep(a.stepId).role as string; } catch { return e.target.split(":")[0]; } };
  const r: Experiment = { ...e, state: "picked", pick: b.arm, ...(typeof b.reason === "string" && b.reason.trim() ? { reason: b.reason.trim().slice(0, 2000) } : {}) };
  db.transaction(() => { db.saveExperiment(r); db.addScores(eid, e.arms.map((a) => ({ role: role(a), model: a.model, promptKind: a.promptKind as "same" | "fuller", picked: a.id === b.arm }))); }); return r;
}

// ---- run
export function pump() {
  if (closing) return;
  for (const j of db.jobsIn("queued")) {
    if (active.has(j.videoId)) continue; active.set(j.videoId, j.id);
    const l = live.get(j.id);
    if (l?.wake) { const w = l.wake; l.wake = null; j.state = "working"; for (const s of j.steps) if (s.state === "waiting") s.state = "doing"; delete j.question; save(j); w(); } else start(j);
  }
}
const release = (j: Job) => { if (active.get(j.videoId) === j.id) active.delete(j.videoId); queueMicrotask(pump); };
const UPDATABLE = ["stills", "impact", "aiStepIds", "steps", "question"];
class Parked extends Error {} // the job waits for the owner and will start again from the top

function start(j: Job) {
  const l: Live = { ac: new AbortController(), pids: [], stopped: false, done: Promise.resolve(), wake: null }; live.set(j.id, l);
  j.state = "working"; delete j.error; delete j.question; save(j); noteStatus(j, "working");
  const onPid = (p: Pid) => { if (l.stopped) { void killTrees([p]); return; } l.pids = [...l.pids.filter(sameProcess), p]; db.setJobPids(j.id, l.pids); };
  l.done = (async () => {
    let out: RunResult = {}, err: unknown = null;
    try {
      out = await trackSpawns(onPid, () => execute(j.id, l), j.id);
      if (out.state === "failed" || out.state === "cancelled") throw new Error(out.error ?? `the run ended as ${out.state}`);
      if (out.state === "needs_owner" && !l.stopped) { const p = db.getJob(j.id); endSteps(p, "waiting"); p.state = "needs_owner"; p.question = out.question ?? "Continue?"; save(p); throw new Parked(); }
    } catch (e) { err = e; }
    if (l.stopped || live.get(j.id) !== l) return; // stop() writes the end state
    live.delete(j.id); let cur = db.getJob(j.id);
    try { if (!err) { if (out.version) addVersion(cur, out); cur = db.getJob(j.id); endSteps(cur, "done"); cur.result = out.version?.id; cur.changes = checkChanges(cur, out.changes ?? []); cur.aiStepIds = [...new Set([...cur.aiStepIds, ...(out.aiStepIds ?? [])])]; cur.state = "ready"; delete cur.question; save(cur); noteStatus(cur, "ready", (n) => n.status === "working"); } } catch (e) { err = e; }
    if (err && !(err instanceof Parked)) { const msg = await mask(String((err as any)?.message ?? err)).catch(() => "the step failed"); cur = db.getJob(j.id); endSteps(cur, "failed"); cur.state = "failed"; cur.error = msg.slice(0, 4000); save(cur); log(j.id, `Failed: ${msg}`); noteStatus(cur, "failed", (n) => n.status === "working"); endExperiment(cur); }
    const left = l.pids.filter(sameProcess); if (left.length) await killTrees(left); db.setJobPids(j.id, []); // nothing of a finished job stays behind
    if (out.version && !err) void untracked(() => buildAll(j.videoId, out.version!.id)).catch((e) => console.error(`media ${j.videoId}: ${e.message}`));
    release(j);
  })().catch((e) => { console.error(`job ${j.id}:`, e); release(j); });
}
function addVersion(j: Job, out: RunResult) {
  const v = out.version!; if (versions(j.videoId).some((x) => x.id === v.id)) throw new Error(`the engine returned version ${v.id}, which is there already`);
  if (!realInside(v.file)) throw new Error(`the finished file of version ${v.id} is missing`); db.insertVersion(j.videoId, { ...v, parent: v.parent ?? j.base, jobId: j.id, imported: false }); emit("video", j.videoId, { version: v.id });
}
const lockOver = (locks: Lock[], c: Change) => locks.some((l) => l.kind === c.kind && overlaps(l.f0, l.f1, c.f0, c.f1));
const checkChanges = (j: Job, cs: Change[]): Change[] => { const locks = db.listLocks(j.videoId); return cs.map((c) => ({ ...c, decision: undefined, lockHit: c.lockHit || lockOver(locks, c) })); };
const endExperiment = (j: Job) => { const id = db.getJobInput(j.id).experimentId; if (!id) return; const e = db.getExperiment(id); if (e.state === "running") db.saveExperiment({ ...e, state: "ready" }); };

async function execute(id: string, l: Live): Promise<RunResult> {
  const j = db.getJob(id), input = db.getJobInput(id), { videoId, base } = j, dead = () => l.stopped || live.get(id) !== l;
  const on = (name: string, detail?: string) => { if (!dead()) step(id, String(name).slice(0, 200), detail === undefined ? undefined : String(detail).slice(0, 500)); };
  const render = () => { const x = db.getJob(id); x.state = "rendering"; save(x); };
  if (j.kind === "edit") {
    const e = await need("engine", "impact"), ov = input.overrides as Overrides; on("Check what changes");
    const i = withLocks(videoId, await getManifest(videoId, base), ov, await e.impact(videoId, base, ov)); if (dead()) throw new Parked();
    const x = db.getJob(id); x.impact = i; save(x);
    const why = [i.needsOwner, i.locksHit.length ? `It changes ${i.locksHit.length} locked range${i.locksHit.length > 1 ? "s" : ""}.` : null, i.lengthDeltaFrames ? `The video gets ${Math.abs(i.lengthDeltaFrames)} frames ${i.lengthDeltaFrames > 0 ? "longer" : "shorter"}.` : null].filter(Boolean);
    if (why.length && !input.confirm) { const p = db.getJob(id); endSteps(p, "waiting"); p.state = "needs_owner"; p.question = `${why.join(" ")} It takes about ${Math.round(i.estS)} s. Continue?`; save(p); throw new Parked(); }
    render(); return e.applyOverrides(videoId, base, ov, on, l.ac.signal);
  }
  if (j.kind === "takes") {
    const ts = await (await need("engine", "makeTakes")).makeTakes(videoId, base, input.line, input.n, input.opts, on, l.ac.signal); if (dead()) throw new Parked();
    const known = new Set((await getManifest(videoId, base)).script.find((x) => x.n === input.line)?.takes.map((t) => t.id)); for (const t of ts) if (!known.has(t.id)) db.insertTake(videoId, base, input.line, t); emit("video", videoId, { takes: input.line }); return {};
  }
  const engine = await need("engine", "workspace").catch((e) => { if (j.kind === "notes") throw e; return {} as any; });
  const ctx: RunCtx = { jobId: id, videoId, base, private: rawManifest(videoId).visibility !== "public", signal: l.ac.signal, on, rules: db.listRules().filter((r) => r.enabled), locks: db.listLocks(videoId), manifest: await getManifest(videoId, base), engine,
    log: (line) => { if (!dead()) log(id, String(line)); }, update: (p) => { if (!dead()) save({ ...db.getJob(id), ...Object.fromEntries(Object.entries(p).filter(([k]) => UPDATABLE.includes(k))) }); },
    model: j.model, confirmed: !!input.confirm, frame: async (n) => frameJpg(n.videoId, n.version, n.frame, n.box).catch(() => null),
    note: (nid, p) => { if (dead() || !j.noteIds.includes(nid)) return; if (p.reply) db.addReply(nid, "ai", p.reply.slice(0, 5000)); emit("notes", videoId, p.status ? db.updateNote(nid, { status: p.status }) : db.getNote(nid)); },
    onStep: (s) => { const x = db.getJob(id); if (!dead() && !x.aiStepIds.includes(s.id)) { x.aiStepIds.push(s.id); save(x); } },
    waitForOwner: async (question, p = {}) => {
      if (dead()) throw new Error("the job was stopped"); if (db.getJobInput(id).answered === question) return; // answered before a restart; a different question still waits
      const x: Job = { ...db.getJob(id), ...p, state: "needs_owner", question }; endSteps(x, "waiting");
      const woke = new Promise<void>((ok, no) => { l.wake = ok; l.ac.signal.addEventListener("abort", () => no(new Error("the job was stopped")), { once: true }); }); save(x); release(x); await woke;
    } };
  if (input.rerun) return (await (await need("runner", "rerun")).rerun(input.rerun.stepId, input.rerun.change, ctx)) ?? {};
  if (input.experimentId) {
    const { arms } = await (await need("runner", "startExperiment")).startExperiment(db.getExperiment(input.experimentId), { models: input.models, prompts: input.prompts }, ctx); if (dead()) throw new Parked();
    const mixed = arms.map((a) => ({ a, k: Math.random() })).sort((x, y) => x.k - y.k).map(({ a }, i) => ({ ...a, id: String.fromCharCode(65 + i) })); // the order and the ids must not show which model made which result
    db.saveExperiment({ ...db.getExperiment(input.experimentId), arms: mixed, state: "ready" }); return { aiStepIds: arms.map((a) => a.stepId) };
  }
  const r = (await (await need("runner", "runNotes")).runNotes(db.getJob(id), j.noteIds.map(db.getNote), ctx)) ?? {}; return r;
}

// ---- owner actions
export async function stop(id: string): Promise<Job> {
  const j = db.getJob(id); if (!["queued", "working", "rendering", "needs_owner"].includes(j.state)) throw new HttpError(409, `nothing to stop: this job is ${j.state}`);
  await halt(id); const c = db.getJob(id); endSteps(c, "failed"); for (const s of c.steps) if (s.state === "waiting") s.state = "failed"; c.state = "cancelled"; delete c.question; save(c); log(id, "Stopped by the owner"); noteStatus(c, "draft"); endExperiment(c); release(c); return publicJob(db.getJob(id));
}
async function halt(id: string) {
  const l = live.get(id), pids = l?.pids ?? db.jobPids(id); if (l) { l.stopped = true; l.ac.abort(new Error("the job was stopped")); }
  const r = await killTrees(pids.filter(sameProcess)); if (r.alive) console.error(`job ${id}: ${r.alive} process(es) did not stop`);
  if (l) { await Promise.race([l.done, Bun.sleep(STOP_WAIT_MS)]); await killTrees(l.pids.filter(sameProcess)); live.delete(id); }
  const g = await killJob(id); if (g.alive) console.error(`job ${id}: ${g.alive} process(es) that left the tree did not stop`); db.setJobPids(id, []); // also those that left with setsid or were reparented
}
export function resume(id: string, b: any = {}): Job {
  const j = db.getJob(id); if (j.state !== "needs_owner") throw new HttpError(409, "this job does not wait for an answer");
  const inp = db.getJobInput(id);
  if (Array.isArray(inp.clash) && inp.clash.length) { // the answer to "Choose which to keep": this run's values, or those of the new base
    if (b.keep !== "run" && b.keep !== "current") bad("choose keep: run or current");
    let ov = inp.overrides as Overrides; if (b.keep === "current") for (const c of inp.clash) { const at = c.at as string[], parent = get(ov, at.slice(0, -1)); if (isObj(parent)) delete parent[at[at.length - 1]]; }
    ov = ownSettings(ov, {}); db.setJobInput(id, { ...inp, overrides: ov, clash: [], kept: b.keep });
    delete j.question; j.steps = []; j.state = "queued"; save(j); db.requeueJob(id); log(id, `The owner: keep ${b.keep === "run" ? "this run's" : `${j.base}'s`} ${inp.clash.length > 1 ? "settings" : "setting"}`); queueMicrotask(pump); return publicJob(db.getJob(id));
  }
  if (!live.get(id)?.wake) db.setJobInput(id, { ...db.getJobInput(id), confirm: true, answered: j.question }); // an edit, or the server started again since: run from the top with the answer
  j.state = "queued"; save(j); db.requeueJob(id); log(id, "The owner: continue"); queueMicrotask(pump); return publicJob(db.getJob(id));
}
// ---- "Build it again" on a newer version: only what this run itself changed, at the level of single settings
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const leaves = (o: unknown, at: string[] = [], out: [string[], unknown][] = []) => { if (isObj(o)) for (const k of Object.keys(o)) leaves(o[k], [...at, k], out); else if (at.length) out.push([at, o]); return out; };
const get = (o: unknown, at: string[]) => at.reduce<unknown>((x, k) => (isObj(x) ? x[k] : undefined), o);
const same = (a: unknown, b: unknown) => stable(a ?? null) === stable(b ?? null);
const put = (o: Record<string, any>, at: string[], v: unknown) => { let x = o; for (const k of at.slice(0, -1)) { if (!isObj(x[k])) x[k] = {}; x = x[k]; } x[at[at.length - 1]] = v; return o; };
/** The settings of a version (what the engine merged into it). An imported version has none. */
export function settingsOf(videoId: string, version: string): Overrides { try { return JSON.parse(fs.readFileSync(path.join(DATA(), "videos", videoId, "versions", `${version}.json`), "utf8")).ov ?? {}; } catch { return {}; } }
/** What a run changed compared with its own base: settings equal to the base are not a change of this run. */
export function ownSettings(ov: Overrides, base: Overrides): Overrides { const out = {}; for (const [at, v] of leaves(ov)) if (!same(v, get(base, at))) put(out, at, v); return out as Overrides; }
/** One setting in plain words, for a question to the owner: what it is (by its words on screen and its time) and its value. */
const WORD: Record<string, string> = { text: "text", sizePx: "size", scale: "size", y: "height", dx: "position across", dy: "position up and down", color: "colour", keyColor: "colour of the key word", font: "font", animation: "animation", hide: "hiding", file: "music file", gain: "level", startS: "start", brightness: "brightness", contrast: "contrast", saturation: "colour strength", warmth: "warmth" };
export function settingWords(at: string[], v: unknown, m?: { fps: number; components: { id: string; label: string; f0: number; text?: string }[]; script?: { n: number; spoken: string }[] }): string {
  const clock = (f: number) => { const t = Math.floor(f / (m?.fps || 30)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
  const part = (id: string, kind: string) => { const c = m?.components.find((x) => x.id === id); const name = (c?.label ?? c?.text ?? "").split(":").pop()!.trim().replace(/\s+/g, " "); return c ? `the ${kind} “${name}” at ${clock(c.f0)}` : `a ${kind}`; };
  const line = (n: string) => { const t = m?.script?.find((x) => String(x.n) === n)?.spoken; return `line ${n}${t ? ` (“${t.split(/\s+/).slice(0, 6).join(" ")}${t.split(/\s+/).length > 6 ? "…" : ""}”)` : ""}`; };
  const val = (x: unknown) => (x === undefined || x === null ? "as in the original" : typeof x === "string" ? (/^t\d+-(\d+)-/.test(x) ? `take ${x.match(/^t\d+-(\d+)-/)![1]}` : `“${x}”`) : typeof x === "boolean" ? (x ? "on" : "off") : String(x));
  const [a, b, c] = at, w = (k?: string) => WORD[k ?? ""] ?? k;
  const what = a === "takes" ? `the take of ${line(b)}` : a === "lines" ? `the words of ${line(b)}` : a === "gaps" ? `the pause before ${line(b)}`
    : a === "captions" ? (b === "text" ? `the text of ${part(c, "caption")}` : `the ${w(b)} of all captions`) : a === "graphics" ? `the ${w(c)} of ${part(b, "graphic")}`
    : a === "music" ? `the music ${w(b)}` : a === "grade" ? `the ${w(b)} of the picture` : at.join(" ");
  return `${what} is ${val(v)}`;
}

export async function retry(id: string, b: any): Promise<Job> {
  const j = db.getJob(id); if (!["failed", "cancelled", "rejected", "ready"].includes(j.state)) throw new HttpError(409, `this job is ${j.state}`);
  const input = db.getJobInput(id); if (input.experimentId && db.getExperiment(input.experimentId).state === "picked") throw new HttpError(409, "this test is finished: start a new one");
  const md = b.model !== undefined && j.kind === "notes" ? await model(j.videoId, b.model, "code") : j.model;
  for (const n of j.noteIds.map(db.findNote)) if (n && n.jobId !== id && ["queued", "working"].includes(n.status)) throw new HttpError(409, "one of these notes is in another job now");
  // a run that gave a result is kept as an earlier try (runner/notes.ts rejectionsOf reads it, with the owner's reason), before its changes are cleared
  if (j.result) { input.history = [...(Array.isArray(input.history) ? input.history : []), { at: now(), base: j.base, state: j.state, changes: j.changes, rejectReason: input.rejectReason }]; delete input.rejectReason; }
  const cur = currentOf(j.videoId).id, from = j.base; if (cur !== j.base) j.base = cur; // the video moved on (or the run was made on an older version): build on the current one
  let clash: string[] = [];
  if (j.kind === "edit" && input.overrides) {
    // only this run's own settings go on top of the new base: what the owner accepted since then stays. A setting changed by both is the owner's choice, never overwritten quietly.
    const old = settingsOf(j.videoId, from), now0 = settingsOf(j.videoId, j.base), own = ownSettings(input.overrides as Overrides, old);
    const both = from === j.base ? [] : leaves(own).filter(([at]) => !same(get(now0, at), get(old, at)));
    input.overrides = own; input.clash = both.map(([at, v]) => ({ at, mine: v, theirs: get(now0, at) }));
    const m = both.length ? await getManifest(j.videoId, j.base).catch(() => undefined) : undefined;
    clash = both.map(([at, v]) => `This run sets ${settingWords(at, v, m)}, but in ${j.base} ${settingWords(at, get(now0, at), m).replace(/^.* is /, "it is ")}.`);
  } else delete input.clash;
  input.currentAtStart = cur; input.confirm = false; delete input.answered; j.noteIds = j.noteIds.filter((n) => db.findNote(n));
  if (j.kind === "notes" && !j.noteIds.length) throw new HttpError(409, "the notes of this job were deleted");
  if (input.experimentId) db.saveExperiment({ ...db.getExperiment(input.experimentId), state: "running", arms: [] });
  Object.assign(j, { state: "queued", steps: [], changes: [], model: md }); for (const k of ["error", "question", "result", "impact", "stills"] as const) delete j[k];
  if (clash.length) { // nothing runs until the owner chooses
    Object.assign(j, { state: "needs_owner", steps: [{ name: CLASH, state: "waiting" }], question: `Since this run was made, ${j.base} changed the same ${clash.length > 1 ? "settings" : "setting"}. ${clash.join(" ")} Choose which to keep.` });
    db.setJobInput(id, input); save(j); log(id, "Try again: The owner must choose"); return publicJob(db.getJob(id));
  }
  db.setJobInput(id, input); save(j); db.requeueJob(id); for (const n of j.noteIds) emit("notes", j.videoId, db.updateNote(n, { jobId: id, status: "queued" })); log(id, "Try again"); queueMicrotask(pump); return publicJob(db.getJob(id));
}
/** The step that a rebuilt edit waits on when the newer version changed the same setting (the UI offers both choices). */
export const CLASH = "Choose a setting";
const deciding = new Set<string>();
export async function decide(id: string, b: any): Promise<Job> {
  if (deciding.has(id)) throw new HttpError(409, "the last answer is still being saved"); deciding.add(id); try { const v = db.getJob(id).videoId; return await oneAtATime(v, () => decideNow(id, b)); } finally { deciding.delete(id); }
}
async function decideNow(id: string, b: any): Promise<Job> {
  const j = db.getJob(id); if (j.state !== "ready") throw new HttpError(409, `this job is ${j.state}, not ready`); if (typeof b.accept !== "boolean") bad("accept must be true or false");
  if (b.accept) onCurrent(j); // checked before any answer is saved
  const set = b.all === true ? (j.changes.some((c) => !c.decision) ? j.changes.filter((c) => !c.decision) : j.changes) : j.changes.filter((c) => c.id === b.changeId).flatMap((c) => mates(j, c)); if (b.all !== true && !set.length) throw new HttpError(404, "no such change");
  const reason = typeof b.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 2000) : undefined; for (const c of set) { c.decision = b.accept ? "accepted" : "rejected"; if (reason) c.reason = reason; else delete c.reason; }
  if (j.changes.some((c) => !c.decision)) return publicJob(save(j));
  const yes = j.changes.filter((c) => c.decision === "accepted"), none = j.changes.length ? !yes.length : !b.accept, mixed = !none && yes.length < j.changes.length;
  // "Reject all" on a run with no changes: there is no change to hold the reason, so it is kept with the job for the next prompt
  if (none) { if (!j.changes.length && reason) db.setJobInput(id, { ...db.getJobInput(id), rejectReason: reason }); delete j.question; j.state = "rejected"; save(j); settle(j); return publicJob(db.getJob(id)); }
  onCurrent(j);
  if (mixed) {
    let e: Pick<Engine, "keepChanges">; try { e = j.kind === "notes" ? await need("runner", "keepChanges").catch(() => need("engine", "keepChanges")) : await need("engine", "keepChanges"); } catch { j.question = "You accepted some changes and rejected others. The Studio cannot build that mix yet. Accept all, reject all, or use Retry."; return publicJob(save(j)); }
    step(id, "Build the accepted changes"); const r = await e.keepChanges!(j.videoId, j, yes, (n, d) => step(id, n, d)); addVersion(j, r); j.result = r.version.id; j.steps = db.getJob(id).steps; endSteps(j, "done"); void buildAll(j.videoId, r.version.id).catch((x) => console.error(`media ${j.videoId}: ${x.message}`));
  }
  onCurrent(j); // the mixed build took time: nothing may have switched the version meanwhile (the video lock stops it; this is the last guard)
  delete j.question; j.state = "accepted"; save(j); settle(j); if (j.result) await setCurrent(j.videoId, j.result); return publicJob(db.getJob(id));
}
/** A result may only become current if it was built on the version that is current at this moment. Anything else would quietly undo what was accepted since. */
function onCurrent(j: Job) {
  if (!j.result) return; // a job without a version (takes)
  const made = getVersion(j.videoId, j.result).parent ?? j.base, cur = currentOf(j.videoId).id;
  if (made !== cur) throw new HttpError(409, `this result was built on ${made}, but ${cur} is the current version. Accepting it would undo what changed since. Use “Build it again on ${cur}” in Runs`);
}
/** Decisions and switches of the current version, one at a time per video: no switch can come between the check and the switch. */
const videoLocks = new Map<string, Promise<unknown>>();
export function oneAtATime<T>(videoId: string, fn: () => Promise<T>): Promise<T> {
  const prev = videoLocks.get(videoId) ?? Promise.resolve(), next = prev.catch(() => {}).then(fn); const tail = next.catch(() => {}); videoLocks.set(videoId, tail);
  void tail.then(() => { if (videoLocks.get(videoId) === tail) videoLocks.delete(videoId); }); return next;
}
export const switchCurrent = (videoId: string, version: string) => oneAtATime(videoId, async () => { mayBeCurrent(videoId, version); return setCurrent(videoId, version); });
/** Make current, Undo and Redo may only go to an original version, an accepted result, or a version that was current before. A result the owner never accepted is not a version of the video yet. */
export function mayBeCurrent(videoId: string, version: string) {
  const v = getVersion(videoId, version), cur = currentOf(videoId).id; if (v.id === cur || v.imported || db.wasCurrent(videoId, v.id)) return;
  const js = db.jobsWithResult(videoId, v.id); if (js.some((j) => j.state === "accepted")) return;
  const j = js[0], made = v.parent ?? j?.base;
  if (j?.state === "rejected") throw new HttpError(409, `${v.id} was rejected. A rejected result cannot become the current version.`);
  if (j?.state === "ready") throw new HttpError(409, made === cur ? `${v.id} is not accepted yet. Compare it with ${cur} and accept it there.` : `${v.id} is not accepted yet, and it was built on ${made}, an older version. Use “Build it again on ${cur}” in Runs.`);
  throw new HttpError(409, `${v.id} was never accepted or current, so it cannot become the current version.`);
}
/** Give each note its result. A note the job did not act on is open again. */
function settle(j: Job) {
  const tied = j.changes.some((c) => c.noteId);
  noteStatus(j, "draft", (n) => { const mine = tied ? j.changes.filter((c) => ofNote(c, n.id)) : j.changes; return tied && !mine.length; });
  for (const nid of j.noteIds) { const n = db.findNote(nid); if (!n || n.jobId !== j.id || n.status === "draft") continue; const mine = tied ? j.changes.filter((c) => ofNote(c, nid)) : j.changes, no = mine.length ? mine.some((c) => c.decision === "rejected") : j.state === "rejected"; emit("notes", j.videoId, db.updateNote(nid, { status: no ? "rejected" : "accepted" })); }
}

// ---- server start and stop
/** Jobs that ran when the last server ended: end their processes (same pid AND start time) and mark them failed. Queued jobs go on; waiting jobs keep waiting. */
export async function recover() {
  closing = false; live.clear(); active.clear();
  for (const j of db.jobsIn("working", "rendering")) {
    const left = db.jobPids(j.id).filter(sameProcess); const r = left.length ? await killTrees(left) : null; await killJob(j.id); db.setJobPids(j.id, []);
    endSteps(j, "failed"); j.state = "failed"; j.error = "Interrupted: the Studio server stopped. Use Retry to run it again."; save(j); log(j.id, `Interrupted${r ? `; ${r.stopped} old process(es) ended` : ""}`); noteStatus(j, "failed"); endExperiment(j);
  }
  pump();
}
export async function shutdown() { closing = true; await Promise.all([...live.keys()].map(halt)); for (const t of pending.values()) clearTimeout(t); pending.clear(); active.clear(); } // rows stay "working": recover() marks them at the next start
