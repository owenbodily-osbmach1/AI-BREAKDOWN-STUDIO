// The owner's notes -> one AI run and one commit per note -> checks -> build -> changes marked as asked for or not.
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AiStepFull, Change, Component, Job, Note, Overrides, VideoManifest } from "../../shared/types.ts";
import { checkFiles, checkRisk, checkSize, codeErrors, newErrors } from "./guards.ts";
import { applyPatch, commitCode, git, head, copyMedia, dropMediaCopy, ensureRepo, hunks, isCode, patchText, resetTo, revert, snapshot } from "./git.ts";
import { assertAllowed, defaultCode, defaultPrivate, isAgent, listModels, model, seesImages } from "./models.ts";
import { checkOverrides, lastJson, merge } from "./overrides.ts";
import { inWorkspace, notePrompt, systemText, targetsOf, type Built as Prompt, type Rejection } from "./prompt.ts";
import { approvalKey, guardLocks, treeOf } from "./locks.ts";
import { credit, type Credit, type Credited, type Piece } from "./credit.ts";
import { amend, runStep, runTakes } from "./recorder.ts";
import { data, getStep, put, putBlob, readJson, safeId } from "./store.ts";
import type { ModelRequest, NoteResult, RunnerCtx, RunResult, StepMeta } from "./types.ts";

export const OVERRIDES_FILE = "overrides.json"; // read by the project's build
const oneLine = (s: unknown, max = 300) => String(s ?? "").replace(/\s+/g, " ").replace(/\s*[—–]\s*/g, ", ").trim().slice(0, max);
const stopped = () => Object.assign(new Error("Stopped."), { name: "AbortError" });

async function frameOf(ctx: RunnerCtx, n: Note) {
  const f = await ctx.frame(n).catch(() => null); if (!f) ctx.log("The frame of this note could not be read, so the AI does not see it."); return f;
}
const freshNote = async (ctx: RunnerCtx, n: Note) => ctx.findNote ? ctx.findNote(n.id) ?? n : (await import("../db.ts")).findNote(n.id) ?? n;

export function pickModel(ctx: RunnerCtx, asked?: string) {
  const id = asked ?? (ctx.manifest.visibility === "public" && !ctx.private ? defaultCode() : defaultPrivate());
  if (!model(id).can.includes("code")) throw new Error(`${model(id).label} cannot change a video.`);
  assertAllowed(id, ctx.videoId, visibility(ctx)); return id;
}
export const visibility = (ctx: Pick<RunnerCtx, "private" | "manifest">) => ctx.private || ctx.manifest.visibility !== "public" ? "private" as const : "public" as const;
export async function mustAnswer(ctx: RunnerCtx, id: string) {
  if (ctx.call) return; const m = (await listModels()).find((x) => x.id === id)!;
  if (!m.available) throw new Error(`${m.label} is not available now: ${m.why} Pick another model. The Studio does not switch by itself.`);
}

/** Put the text changes of a model without file tools into the workspace. Returns the reason if it cannot. */
export function applyEdits(dir: string, edits: unknown): string | null {
  if (!Array.isArray(edits) || !edits.length) return "The answer had no edits.";
  const next = new Map<string, string>();
  for (const e of edits) {
    const { file, old, new: to } = (e ?? {}) as Record<string, unknown>;
    if (typeof file !== "string" || typeof old !== "string" || typeof to !== "string" || !old) return "Each edit needs file, old and new as text.";
    if (file.startsWith("/") || file.split("/").includes("..") || !isCode(file)) return `${file} is not a code file of this video.`;
    let at = dir; for (const p of file.split("/")) { at = join(at, p); if (!existsSync(at)) return `There is no file ${file}.`; if (lstatSync(at).isSymbolicLink()) return `${file} is a link to a shared file.`; }
    const t = next.get(file) ?? readFileSync(at, "utf8"), n = t.split(old).length - 1;
    if (n !== 1) return `In ${file} the "old" text was found ${n} times. It must be there exactly once: ${JSON.stringify(old.slice(0, 120))}`;
    next.set(file, t.split(old).join(to));
  }
  for (const [f, t] of next) writeFileSync(join(dir, f), t); return null;
}

export interface Recipe { note: Note; parts: string[]; mode: "agent" | "json"; model: string }
/** Everything that one model run on one note needs. Re-runs and experiments use it too. */
export interface Attempt {
  ctx: RunnerCtx; dir: string; note: Note; model: string; prompt?: Prompt; retry?: string; without?: string[]; examples?: string | null;
  params?: ModelRequest["params"]; meta?: Partial<StepMeta>; start: string; from: string; // start = first commit of the job, from = commit before this run
}
export type AttemptResult = { ok: true; kind: "overrides" | "code"; reply: string; patch?: Overrides; files: string[]; commit: string; step: AiStepFull }
  | { ok: false; question?: string; error?: string; step: AiStepFull; fatal?: boolean };

export const modeOf = (id: string) => isAgent(id) ? "agent" as const : "json" as const;
/** One model call for one note, with all checks. After a failure the workspace is back at `from`. */
export async function attempt(a: Attempt): Promise<AttemptResult> {
  const { ctx, dir, note, from } = a, m = ctx.manifest, mode = modeOf(a.model), sees = seesImages(a.model);
  if (mode === "agent") await copyMedia(dir);
  const frame = sees ? await frameOf(ctx, note) : null, before = snapshot(dir);
  const targets = targetsOf(m, note).list, prePatch = a.start === from ? "" : await patchText(dir, a.start, from);
  const rejected = a.prompt ? [] : await rejectionsOf(ctx, note.id);
  const build = (moreFiles?: string[]) => notePrompt({ m, note, rules: ctx.rules, locks: ctx.locks, dir, frame, mode, moreFiles, rejected, retry: a.retry, without: a.without, examples: a.examples });
  let p = a.prompt ?? build(), done: Awaited<ReturnType<typeof runStep>>, ans: Record<string, unknown> | null = null;
  const send = (x: Prompt, parentId?: string) => runStep({ model: a.model, system: systemText(), prompt: x.text, images: sees ? x.images : [], cwd: mode === "agent" ? dir : undefined, params: { timeoutMs: 10 * 60_000, ...a.params }, signal: ctx.signal, onEvent: ctx.log }, {
    videoId: ctx.videoId, visibility: visibility(ctx), role: "edit", title: `Note at ${(note.f0 / m.fps).toFixed(1)} s: ${oneLine(note.text, 80)}`, jobId: ctx.jobId, noteId: note.id, componentIds: targets.map((t) => t.id), filesGiven: x.files,
    base: { version: ctx.base, commit: from, prePatch: prePatch && putBlob(prePatch, "patch") }, source: ctx, ...a.meta, parentId: parentId ?? a.meta?.parentId,
    extra: { promptParts: x.parts, recipe: putBlob(JSON.stringify({ note, parts: x.parts, mode, model: a.model } satisfies Recipe), "json"), notSeen: frame ? undefined : "The AI did not see the video frame.", ...a.meta?.extra } });
  done = await send(p);
  const undo = () => resetTo(dir, from, before);
  const no = async (error: string, fatal = false): Promise<AttemptResult> => { await undo(); return { ok: false, error, fatal, step: await amend(done.step, { status: done.step.status === "cancelled" ? "cancelled" : "failed", params: { error } }, ctx) }; };
  if (done.reply.status === "cancelled" || ctx.signal.aborted) { await undo(); throw stopped(); }
  if (done.reply.status !== "ok") return no(done.reply.error ?? "The model call failed.", true); // asking the same model again would not help
  ans = lastJson(done.reply.text);
  if (mode === "json" && ans?.kind === "files" && Array.isArray(ans.files) && !a.prompt) {
    const more = ans.files.filter((f): f is string => typeof f === "string" && isCode(f) && before.get(f)?.[0] === "f").slice(0, 5);
    if (!more.length) return no("The AI asked for files that do not exist.");
    p = build(more); done = await send(p, done.step.id); if (done.reply.status === "cancelled") throw stopped(); if (done.reply.status !== "ok") return no(done.reply.error ?? "The model call failed.", true); ans = lastJson(done.reply.text);
  }
  if (!ans) return no("The answer did not end with a JSON object.");
  const say = oneLine(ans.reply) || "Done.";

  if (ans.kind === "question") { await undo(); const question = oneLine(ans.question, 400); return question ? { ok: false, question, step: await amend(done.step, { params: { result: { question } } }, ctx) } : no("The AI asked a question but did not write it."); }
  if (mode === "json" && ans.kind === "code") { const e = applyEdits(dir, ans.edits); if (e) return no(e); }
  const diff = checkFiles(dir, before, snapshot(dir)); if (diff.error) return no(diff.error);

  if (ans.kind === "overrides" || ans.kind === "retake") {
    if (diff.files.length) return no("The AI edited files and also gave settings. Only one of the two is allowed.");
    let patch = (ans.kind === "retake" ? {} : ans.patch) as Overrides; const n = Number(ans.line);
    if (ans.kind === "retake" && !m.script.some((l) => l.n === n)) return no(`There is no line ${ans.line}.`);
    const bad = ans.kind === "retake" ? null : checkOverrides(patch, m); if (bad) return no(`The settings are not valid: ${bad}.`);
    // New words, or the same words again, need new voice takes. The best one is chosen; the owner can pick another.
    const voice = ans.kind === "retake" ? [[String(n), undefined] as const] : Object.entries(patch.lines ?? {}).filter(([l]) => !patch.takes?.[l]);
    for (const [line, text] of voice) {
      const old = new Set(m.script.find((l) => String(l.n) === line)?.takes.map((t) => t.id)); let takes;
      try { takes = await runTakes({ videoId: ctx.videoId, base: ctx.base, line: Number(line), n: 3, text, noteId: note.id, parentId: done.step.id }, ctx); } catch (e) { if (ctx.signal.aborted) throw stopped(); return no(`The new voice takes failed: ${oneLine((e as Error).message)}`, true); }
      const fresh = takes.filter((t) => !old.has(t.id)), best = fresh.find((t) => t.ok) ?? fresh.find((t) => t.ok === undefined);
      if (!best) return no(`The new voice takes for line ${line} did not say the right words.`, true); patch = merge(patch, { takes: { [line]: best.id } });
    }
    const file = join(dir, OVERRIDES_FILE), now = readJson<Overrides>(file) ?? {}; writeFileSync(file, `${JSON.stringify(merge(now, patch), null, 1)}\n`);
    const commit = await commitCode(dir, `note ${note.id}: settings`, [OVERRIDES_FILE]);
    if (!(await hunks(dir, from, commit)).length) return no(NOTHING_SET);
    return { ok: true, kind: "overrides", reply: say, patch, files: [OVERRIDES_FILE], commit, step: await amend(done.step, { params: { result: patch, commit } }, ctx) };
  }
  if (ans.kind !== "code") return no("The answer has no known kind.");
  if (!diff.files.length) return no(NOTHING);
  const commit = await commitCode(dir, `note ${note.id}: code`, diff.files), h = await hunks(dir, from, commit); if (!h.length) return no(NOTHING);
  const bad = checkSize(h) ?? checkRisk(h); if (bad) return no(bad);
  const after = await codeErrors(dir, diff.files), seen = after.length ? await atCommit(dir, from, commit, () => codeErrors(dir, diff.files)) : [], errs = newErrors(seen, after);
  if (errs.length) return no(`The new code has ${errs.length} error${errs.length > 1 ? "s" : ""}: ${errs.slice(0, 4).join(" | ").slice(0, 900)}`);
  const touches = (file: string, line: number, len: number) => { const t = targets.filter((c) => c.files.some((f) => inWorkspace(f.path, m.id, dir) === file && (!f.line || line < (f.endLine ?? f.line) + 1 && f.line < line + len + 1))); return (t.length ? t : targets).map((c) => c.id); };
  const step = await amend(done.step, { filesWritten: diff.files, edits: h.map((x) => ({ file: x.file, before: x.before, after: x.after, componentIds: touches(x.file, x.line, x.after.split("\n").length) })), params: { result: h.slice(0, 20), commit } }, ctx);
  return { ok: true, kind: "code", reply: say, files: diff.files, commit, step };
}
export const NOTHING = "The AI said that it changed the code, but every file is the same as before. Nothing was changed, so there is no new version.";
export const NOTHING_SET = "The AI gave settings that the video has already. Nothing was changed, so there is no new version.";
/** Earlier jobs on this note (same video only) where the owner rejected the change, oldest first, with what was tried and their reason word for word. */
/** One finished run of a job as the owner decided it. jobs.ts keeps the earlier runs of a job in its input as `history` when they use Retry. */
export interface PastRun { at: string; base: string; state: Job["state"]; changes: Change[]; rejectReason?: string }
export async function rejectionsOf(ctx: RunnerCtx, noteId: string): Promise<Rejection[]> {
  const db = await import("../db.ts"), jobs = ctx.jobsOf ? ctx.jobsOf(ctx.videoId) : db.listJobs(ctx.videoId, 1000), fps = ctx.manifest.fps, t = (f: number) => `${(f / fps).toFixed(1)} s`;
  const input = (id: string) => { try { return db.getJobInput(id); } catch { return {}; } };
  const runs = jobs.filter((j) => j.videoId === ctx.videoId && j.noteIds.includes(noteId)).flatMap((j) => {
    const inp = input(j.id), st = readJson<State>(statePath(j.id)), hist = (Array.isArray(inp.history) ? inp.history : []) as PastRun[];
    const earlier = hist.map((h, k) => ({ run: h, result: st?.past?.[k] })), now = j.id === ctx.jobId ? [] : [{ run: { at: j.createdAt, base: j.base, state: j.state, changes: j.changes, rejectReason: inp.rejectReason } as PastRun, result: st?.results }];
    return [...earlier, ...now];
  }).sort((a, b) => String(a.run.at).localeCompare(String(b.run.at)));
  return runs.flatMap(({ run: j, result }) => {
    if (!["accepted", "rejected"].includes(j.state)) return [];
    const cs = j.changes ?? [], tied = cs.some((c) => c.noteId), mine = cs.filter((c) => tied ? ((c as Credited).noteIds ?? [c.noteId]).includes(noteId) : true), no = mine.filter((c) => c.decision === "rejected");
    if (!no.length && !(j.state === "rejected" && !mine.length)) return [];
    const r = result?.find((x) => x.noteId === noteId), reasons = [...new Set([...no.map((c) => c.reason), mine.length ? undefined : j.rejectReason].filter((x): x is string => !!x))];
    const tried = r ? `${r.reply}${r.kind === "overrides" && r.patch ? ` (settings: ${JSON.stringify(r.patch)})` : r.files?.length ? ` (files: ${r.files.join(", ")})` : ""}` : "not recorded";
    return [{ when: j.at, version: j.base, tried, changes: no.map((c) => `${c.kind} ${t(c.f0)} to ${t(c.f1)}${c.summary ? `: ${c.summary}` : ""}`), reason: reasons.length ? reasons.join("\n") : undefined }];
  });
}
/** Run a check on an earlier commit, then come back. */
async function atCommit<T>(dir: string, old: string, back: string, fn: () => Promise<T>) {
  const { git } = await import("./git.ts"); await git(dir, ["checkout", "-q", "--detach", old]); try { return await fn(); } finally { await git(dir, ["checkout", "-q", "--detach", back]); }
}

// ---- which changes did the owner ask for
const MOVED = "later parts moved"; // the engine writes this when a line changed its length or its place
// A note covers its range and its targets. Only words that clearly mean the whole video widen it. "Each word here" does not:
// when in doubt the change is flagged, because a flag costs the owner one look and a missed change costs their trust.
const WHOLE = /\b(the\s+)?(whole|entire|full|complete)\s+(video|clip|film|thing)\b|\b(throughout|across|in|over)\s+the\s+(whole\s+|entire\s+)?video\b|\beverywhere\b|\ball\s+the\s+way\s+through\b|\bfrom\s+(the\s+)?(start|beginning)\s+to\s+(the\s+)?(end|finish)\b/i;
const ALL_OF = /\b(all|every|each)\s+(of\s+the\s+|the\s+)?(captions?|titles?|graphics?|labels?|subtitles?|shots?|scenes?|lines?|voices?|sound\s+effects?)\b/i, HERE = /\b(here|this|these|those|now)\b/i;
/** True only when the note's words say the whole video ("the whole video", "throughout the video", or "all captions" with no "here" or "this") and do not point at a place. */
// A note that points at a place is about that place, whatever else it says ("the full clip feels slow at this point")
const POINT = /\b(here|right now|at this (point|moment|time|spot|second|frame)|at that (point|moment)|this (part|bit|moment|spot|shot|scene|section|second|frame|line|caption|word|one))\b/i;
export const wholeVideo = (text: string) => !POINT.test(text) && (WHOLE.test(text) || (ALL_OF.test(text) && !HERE.test(text)));
/** Mark each change: its note unit (`credits`, from what each note's own commit changes), whether a note of that unit asked for it, and locks. Without credits only a job with one note can name the note. */
export function markChanges(changes: Change[], notes: Note[], results: NoteResult[], m: VideoManifest, locks: RunnerCtx["locks"], credits?: Credit[]): Credited[] {
  const hit = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1, pad = Math.round(m.fps * 0.5);
  const wants = notes.filter((n) => results.some((r) => r.noteId === n.id && r.outcome === "done")).map((n) => {
    const ts: Component[] = m.components.filter((c) => n.targets.includes(c.id)), sound = ts.length && ts.every((c) => ["music", "sfx"].includes(c.track)), eyes = ts.length && ts.every((c) => !["voice", "music", "sfx"].includes(c.track));
    const at: [number, number][] = wholeVideo(n.text) ? [[0, Infinity]] : [[n.f0, n.f1], ...ts.map((c) => [c.f0, c.f1] as [number, number])];
    const r = results.find((x) => x.noteId === n.id)!, moves = !!(r.patch?.gaps || r.patch?.takes || r.patch?.lines) && changes.some((c) => c.summary.includes(MOVED)); // new words or a new pause move everything behind them: that is part of the wish
    return { n, r, at: moves ? at.map(([a]): [number, number] => [a, Infinity]) : at, kinds: moves ? ["picture", "audio"] : sound ? ["audio"] : eyes ? ["picture"] : ["picture", "audio"] };
  });
  return changes.map((c, i) => {
    const cr = credits?.[i], owners = cr ? wants.filter((w) => cr.noteIds.includes(w.n.id)) : wants.length === 1 ? wants : [];
    const asked = owners.filter((w) => w.kinds.includes(c.kind)).flatMap((w) => w.at).map(([a, b]): [number, number] => [a - pad, b + pad]).sort((x, y) => x[0] - y[0]).reduce<[number, number][]>((l, r) => { const z = l.at(-1); if (z && r[0] <= z[1]) z[1] = Math.max(z[1], r[1]); else l.push([...r]); return l; }, []); // two notes side by side ask for one longer range together
    const inside = asked.some(([a, b]) => c.f0 >= a && c.f1 <= b), lockHit = c.lockHit || locks.some((l) => l.kind === c.kind && hit(c.f0, c.f1, l.f0, l.f1));
    const out: Credited = { ...c, noteId: cr ? cr.noteId : owners[0]?.n.id ?? c.noteId, commit: cr ? cr.commit : owners[0]?.r.commit ?? c.commit, requested: inside, lockHit };
    if (cr && cr.noteIds.length > 1) out.noteIds = cr.noteIds; else delete out.noteIds; return out;
  });
}

// ---- the job
interface State { dir: string; start: string; base: string; results: NoteResult[]; asked: string[]; okLocks?: string[] /* "lock@tree" the owner let through */; finished?: boolean /* a result was given */; round?: number; past?: NoteResult[][] /* results of earlier rounds, one per history entry */ }
const statePath = (jobId: string) => join(data(), "jobs", safeId(jobId), "runner.json");

async function build(ctx: RunnerCtx, dir: string, results: NoteResult[]) {
  const done = results.filter((r) => r.outcome === "done");
  // Settings only: the engine's own fast path. Otherwise build the workspace as it is.
  if (done.every((r) => r.kind === "overrides")) return ctx.engine.applyOverrides(ctx.videoId, ctx.base, done.reduce((o, r) => merge(o, r.patch), {} as Overrides), ctx.on, ctx.signal);
  return ctx.engine.buildFrom(dir, ctx.videoId, ctx.base, ctx.on, ctx.signal);
}

export async function runNotes(job: Job, notes: Note[], ctx: RunnerCtx): Promise<RunResult> {
  const id = pickModel(ctx, job.model ?? ctx.model); await mustAnswer(ctx, id);
  const todo = notes.filter((n) => n.verdict !== "ok" && n.status !== "parked" && !n.tags.some((t) => /^#?idea$/i.test(t)) && n.text.trim());
  if (!todo.length) throw new Error("There is no note to work on. Ideas and approvals are not sent to the AI.");
  // After a restart the finished notes are still committed in the workspace
  // A job that already gave a result and runs again is a Retry (after a reject, or to try once more): start fresh, so the AI is asked again with the owner's reason and every lock is checked again.
  const was = readJson<State>(statePath(job.id)); let st = was && !was.finished && was.base === ctx.base && existsSync(was.dir) ? was : null;
  if (!st) { ctx.on("Private copy"); const round = was ? (was.round ?? 0) + 1 : 0, { dir } = await ctx.engine.workspace(ctx.videoId, ctx.base, round ? `${job.id}-r${round}` : job.id); st = { dir, start: await ensureRepo(dir), base: ctx.base, results: [], asked: [], round, past: was?.finished ? [...(was.past ?? []), was.results] : was?.past }; }
  const s = st, save = () => put(statePath(job.id), JSON.stringify(s)), { head } = await import("./git.ts"); save();
  const stepIds = () => s.results.flatMap((r) => r.stepIds), put1 = (r: NoteResult) => { s.results = [...s.results.filter((x) => x.noteId !== r.noteId), r]; save(); ctx.update({ aiStepIds: [...new Set([...job.aiStepIds, ...stepIds()])] }); };

  const work = async (n: Note, k: number, retry?: string): Promise<string | null> => { // returns a question, or null
    const old = s.results.find((r) => r.noteId === n.id), ids = [...(old?.stepIds ?? [])]; let tries = old?.tries ?? 0;
    for (;;) {
      ctx.on(`Note ${k + 1} of ${todo.length}`, retry ? `second try, ${model(id).label}` : model(id).label); tries++;
      const r = await attempt({ ctx, dir: s.dir, note: n, model: id, retry, start: s.start, from: await head(s.dir), meta: retry ? { parentId: ids.at(-1) } : undefined }); ids.push(r.step.id);
      if (r.ok) { put1({ noteId: n.id, outcome: "done", kind: r.kind, commit: r.commit, reply: r.reply, patch: r.patch, files: r.files, stepIds: ids, tries }); return null; }
      if (r.question) { put1({ noteId: n.id, outcome: "skipped", reply: r.question, stepIds: ids, tries: 0 }); return r.question; }
      ctx.log(`Note ${k + 1}: ${r.error}`);
      if (r.fatal || tries >= 2) { put1({ noteId: n.id, outcome: "failed", reply: r.error!, stepIds: ids, tries }); return null; }
      retry = r.error;
    }
  };
  let open: { n: Note; k: number; q: string }[] = [];
  for (const [k, n] of todo.entries()) {
    const had = s.results.find((r) => r.noteId === n.id); if (had && had.outcome !== "skipped") continue;
    const q = had && !hasAnswer(n) ? had.reply : await work(n, k); if (q) open.push({ n, k, q });
  }
  if (open.length) {
    for (const o of open) if (!s.asked.includes(o.n.id)) { ctx.note(o.n.id, { reply: o.q }); s.asked.push(o.n.id); save(); }
    await ctx.waitForOwner(open.length === 1 ? open[0].q : open.map((o) => `Note ${o.k + 1}: ${o.q}`).join("\n"));
    for (const o of open) {
      const n = await freshNote(ctx, o.n);
      if (!hasAnswer(n)) { put1({ ...s.results.find((r) => r.noteId === n.id)!, outcome: "skipped", reply: "You did not answer my question, so I left this note alone." }); continue; }
      if (await work(n, o.k)) put1({ ...s.results.find((r) => r.noteId === n.id)!, outcome: "failed", reply: "I still do not understand this note. Please write it again with more detail." });
    }
  }

  let built: Awaited<ReturnType<typeof build>> | null = null, shown = false; const okLocks = new Set([...(ctx.approvedLocks ?? []), ...(s.okLocks ?? [])]); // keys hold only for the same content
  while (s.results.some((r) => r.outcome === "done")) {
    if (ctx.signal.aborted) throw stopped();
    // Locks first: a change that may reach a locked range waits for the owner before stills or the build
    await guardLocks(ctx, s.dir, okLocks); s.okLocks = [...okLocks].filter((k) => k.includes("@")); save();
    try {
      const slow = s.results.filter((r) => r.outcome === "done" && r.kind === "code" && r.files?.some((f) => ctx.engine.isSlow?.(ctx.videoId, ctx.base, f))).map((r) => todo.find((n) => n.id === r.noteId)!);
      if (slow.length && !shown) {
        const frames = [...new Set(slow.flatMap((n) => [n.f0, Math.floor((n.f0 + n.f1) / 2), n.f1 - 1]))].slice(0, 6); ctx.on("Stills");
        const stills = await ctx.engine.stills(s.dir, frames); shown = true; ctx.update({ stills });
        await ctx.waitForOwner("These stills show the new picture. Shall I render the whole change? It can take many minutes.", { stills });
      }
      ctx.on("Build"); built = await build(ctx, s.dir, s.results); break;
    } catch (e) {
      if (ctx.signal.aborted || (e as Error).name === "AbortError") throw e;
      // Find the note that broke the build: the one whose file is named in the error, else the last code note
      const msg = oneLine((e as Error).message, 900), code = s.results.filter((r) => r.outcome === "done" && r.kind === "code").reverse(); if (!code.length) throw e;
      const bad = code.find((r) => r.files?.some((f) => msg.includes(f))) ?? code[0], k = todo.findIndex((n) => n.id === bad.noteId); ctx.log(`The build failed after note ${k + 1}: ${msg}`);
      if (!await revert(s.dir, bad.commit!)) throw e;
      put1({ ...bad, outcome: "failed", commit: undefined, reply: `The video did not build with this change: ${msg.slice(0, 300)}` });
      if (bad.tries < 2) await work(todo[k], k, `The build failed: ${msg}`);
    }
  }
  for (const n of todo) {
    const r = s.results.find((x) => x.noteId === n.id)!;
    ctx.note(n.id, r.outcome === "done" ? { reply: r.reply } : { reply: r.outcome === "failed" ? `This note is not done. ${r.reply}` : r.reply, status: r.outcome === "failed" ? "failed" : "draft" });
  }
  const results = todo.map((n) => s.results.find((r) => r.noteId === n.id)!);
  if (!built) throw new Error(results.length === 1 ? results[0].reply : `No note could be done. ${results.map((r) => `Note ${todo.findIndex((n) => n.id === r.noteId) + 1}: ${r.reply}`).join(" ").slice(0, 900)}`);
  dropMediaCopy(s.dir); s.finished = true; save();
  const credits = await credit(ctx, s.dir, s.start, await piecesOf(s.dir, s.start, results), built.changes);
  return { version: built.version, changes: markChanges(built.changes, todo, results, ctx.manifest, ctx.locks, credits), aiStepIds: stepIds(), notes: results };
}
/** The notes whose edits were already in the code when this step ran. Their changes are in a re-run too, and they were asked for. */
export function notesBefore(step: AiStepFull): { notes: Note[]; results: NoteResult[] } {
  const s = step.jobId ? readJson<State>(statePath(step.jobId)) : null, k = s?.results.findIndex((r) => r.stepIds.includes(step.id)) ?? -1, results = k > 0 ? s!.results.slice(0, k).filter((r) => r.outcome === "done") : [];
  return { results, notes: results.flatMap((r) => { const p = getStep(r.stepIds.at(-1)!)?.params.recipe, x = typeof p === "string" ? readJson<Recipe>(p) : null; return x ? [x.note] : []; }) };
}
const hasAnswer = (n: Note) => n.replies.at(-1)?.by === "owner" && n.replies.some((r) => r.by === "ai");

/** Partial accept: build the result again without the rejected notes. Changes of one note go together, because they are one commit. */
export async function keepNotes(job: Job, rejected: string[], ctx: RunnerCtx): Promise<RunResult> {
  const s = readJson<State>(statePath(job.id)); if (!s || !existsSync(s.dir)) throw new Error("The private copy of this job is gone, so single notes cannot be taken out. Accept all or reject all.");
  const stay = s.results.filter((r) => r.outcome === "done" && !rejected.includes(r.noteId)), out = s.results.filter((r) => r.outcome === "done" && rejected.includes(r.noteId));
  if (!stay.length) throw new Error("Every note was rejected. Nothing is left to build."); if (!out.length) return { aiStepIds: [], notes: stay };
  // Work in a fresh copy with only the kept commits, so the first result stays as it was
  const { dir } = await ctx.engine.workspace(ctx.videoId, s.base, `${job.id}-keep-${Bun.hash(rejected.slice().sort().join()).toString(36)}`), { git } = await import("./git.ts"); await ensureRepo(dir);
  const start = await head(dir), kept: NoteResult[] = [];
  // Each kept note's own commit, merged three ways onto the base (git cherry-pick), so a later note that wrote near an earlier one still applies
  await git(dir, ["fetch", "-q", "--no-tags", s.dir, "HEAD"]);
  for (const r of s.results.filter((x) => stay.includes(x)).sort((a, b) => order(s, a) - order(s, b))) {
    if (r.kind === "overrides") { const f = join(dir, OVERRIDES_FILE); writeFileSync(f, `${JSON.stringify(merge(readJson<Overrides>(f) ?? {}, r.patch), null, 1)}\n`); kept.push({ ...r, commit: await commitCode(dir, `note ${r.noteId}: settings`, [OVERRIDES_FILE]) }); continue; } // settings merge; their commits touch the same file
    try { await git(dir, ["cherry-pick", "--allow-empty", "--keep-redundant-commits", r.commit!]); } catch { await git(dir, ["cherry-pick", "--abort"], { ok: [1, 128] }); throw new Error("Two notes changed the same place in the code, so they cannot be split. Accept both or reject both."); }
    kept.push({ ...r, commit: await head(dir) }); // the commit of THIS copy: the one that is built
  }
  // The owner's yes during the job holds for less of the same change: the kept notes are part of what they let through
  const tree = await treeOf(s.dir), yes = (ctx.locks ?? []).filter((l) => s.okLocks?.includes(approvalKey(l.id, tree))).map((l) => l.id);
  await guardLocks(ctx, dir, new Set([...(ctx.approvedLocks ?? []), ...yes]));
  const b = await build(ctx, dir, kept), notes = job.noteIds.map((n) => ctx.findNote?.(n)).filter((n): n is Note => !!n), all = notes.length ? notes : await Promise.all(job.noteIds.map(async (n) => (await import("../db.ts")).findNote(n))).then((x) => x.filter((n): n is Note => !!n));
  const credits = await credit(ctx, dir, start, await piecesOf(dir, start, kept), b.changes);
  return { version: b.version, changes: markChanges(b.changes, all.filter((n) => kept.some((r) => r.noteId === n.id)), kept, ctx.manifest, ctx.locks, credits), aiStepIds: [], notes: kept };
}
const order = (s: State, r: NoteResult) => s.results.indexOf(r);
/** The done notes as commits, in the order they are on the built branch. */
export async function piecesOf(dir: string, start: string, rs: Pick<NoteResult, "noteId" | "outcome" | "commit" | "kind" | "patch">[]): Promise<Piece[]> {
  const line = (await git(dir, ["rev-list", "--reverse", `${start}..HEAD`])).trim().split("\n"), at = (c: string) => { const i = line.indexOf(c); return i < 0 ? Infinity : i; };
  return rs.filter((r) => r.outcome === "done" && r.commit && at(r.commit) < Infinity).map((r) => ({ noteIds: [r.noteId], commit: r.commit!, patch: r.kind === "overrides" ? r.patch : undefined })).sort((a, b) => at(a.commit) - at(b.commit));
}

/** Put earlier edits of the same job into a fresh workspace, so a re-run starts from the same code. */
export async function restore(dir: string, prePatch?: string) {
  const start = await ensureRepo(dir); if (!prePatch) return { start, from: start };
  await applyPatch(dir, readFileSync(prePatch, "utf8")); return { start, from: await commitCode(dir, "earlier notes of this job") };
}
