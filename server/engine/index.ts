/**
 * The engine: one adapter for every project that follows docs/PROJECT-CONTRACT.md.
 *   $DATA/videos/<id>/project.json      where the video came from
 *   $DATA/videos/<id>/tree/vN/          the complete source of version N (never changed after it is written)
 *   $DATA/videos/<id>/files/vN.mp4      the finished file
 *   $DATA/videos/<id>/versions/vN.json  its settings (`ov`) and its timeline
 *   $DATA/videos/<id>/work/<job>/       a private copy for one job; an AI edits here
 *   $DATA/videos/<id>/takes/            new voice takes
 */
import fs from "node:fs";
import path from "node:path";
import type { AiStepFull, Change, Component, Impact, Overrides, ScriptLine, Version, VideoManifest } from "../../shared/types.ts";
import type { Built, On } from "../modules.ts";
import { config } from "../config.ts";
import { maskDeep } from "../ingest/mask.ts";
import { git } from "../runner/git.ts";
import { merge } from "../runner/overrides.ts";
import { DATA, missingPrograms, now, safeId, stepRefs, writeAtomic } from "../util.ts";
import { compareFiles, ranges, type Range } from "./compare.ts";
import { fileOf, inside, readProject, readTimeline, treeDir, videoDir, type ProjectFile, type Timeline } from "./project.ts";
import { runCommand } from "./run.ts";

interface Rec { id: string; n: number; ov: Overrides; buildS: number; timeline: Timeline }
const recFile = (id: string, v: string) => path.join(videoDir(id), "versions", `${safeId(v, "version")}.json`);
const recs = new Map<string, Rec>();
function record(id: string, v: string): Rec {
  const f = recFile(id, v), hit = recs.get(f); if (hit) return hit; if (!fs.existsSync(f)) throw new Error(`There is no record of version ${v}. Import the project again.`);
  const r = JSON.parse(fs.readFileSync(f, "utf8")) as Rec; recs.set(f, r); return r;
}
const OV = "overrides.json", TAKES = "studio-takes.json";
const readOv = (dir: string): Overrides => { try { return JSON.parse(fs.readFileSync(path.join(dir, OV), "utf8")); } catch { return {}; } };
const writeJson = (f: string, v: unknown) => writeAtomic(f, `${JSON.stringify(v, null, 1)}\n`);

// ---- folders
const NEVER = new Set([".git", ".studio-tmp", ".studio-ai", "out", ".env", ".DS_Store"]);
const matches = (glob: string, rel: string) => rel === glob.replace(/\/$/, "") || new Bun.Glob(glob).match(rel);
/** Copy a project. `link` folders (big media, node_modules) become links to the real folder, so they are never copied and never changed. */
function copyTree(from: string, to: string, p: ProjectFile) {
  const links = new Set([...p.link.map((l) => l.replace(/\/$/, "")), "node_modules"]);
  const walk = (rel: string) => {
    fs.mkdirSync(path.join(to, rel), { recursive: true });
    for (const e of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name, src = path.join(from, r), dst = path.join(to, r);
      if (NEVER.has(e.name) || e.name.startsWith(".env") || p.ignore.some((g) => matches(g, r))) continue;
      if (links.has(r) || e.isSymbolicLink()) { fs.symlinkSync(fs.realpathSync(src), dst); continue; }
      if (e.isDirectory()) walk(r); else if (e.isFile()) fs.copyFileSync(src, dst, fs.constants.COPYFILE_FICLONE);
    }
  };
  walk("");
}
async function newWorkspace(id: string, base: string, name: string): Promise<string> {
  const dir = path.join(videoDir(id), "work", safeId(name, "job")), from = treeDir(id, base); if (!fs.existsSync(from)) throw new Error(`The source of version ${base} is not here. Import the project again.`);
  fs.rmSync(dir, { recursive: true, force: true }); const p = readProject(from); copyTree(from, dir, p);
  await git(dir, ["init", "-q"]); fs.appendFileSync(path.join(dir, ".git/info/exclude"), `\n${["/out/", "/.studio-tmp/", "/.studio-ai/", "/node_modules", ...p.link.map((l) => `/${l.replace(/\/$/, "")}`)].join("\n")}\n`);
  await git(dir, ["add", "-A"]); await git(dir, ["commit", "-q", "--allow-empty", "-m", `Version ${base}`]); return dir;
}
/** Settings can name files outside the copy: a chosen voice take, a music file. Bring them in, and leave paths that the build can read. */
function prepare(dir: string, id: string, base: string) {
  const ov = readOv(dir), m = ov.music?.file;
  if (m && path.isAbsolute(m)) { const own = m.match(/\/videos\/[^/]+\/tree\/v\d+\/(.+)$/)?.[1]; let rel = own && fs.existsSync(path.join(dir, own)) ? own : ""; if (!rel) { rel = `studio-music/${path.basename(m)}`; fs.mkdirSync(path.join(dir, "studio-music"), { recursive: true }); fs.copyFileSync(m, path.join(dir, rel)); } ov.music!.file = rel; }
  const map: Record<string, { id: string; file: string }> = {}, lines = record(id, base).timeline.script;
  for (const [n, take] of Object.entries(ov.takes ?? {})) {
    const known = lines.find((l) => String(l.n) === n)?.takes.find((t) => t.id === take)?.file, own = known?.match(/\/videos\/[^/]+\/tree\/v\d+\/(.+)$/)?.[1];
    if (own && fs.existsSync(path.join(dir, own))) { map[n] = { id: take, file: own }; continue; }
    const src = known && fs.existsSync(known) ? known : takeFile(id, take); if (!src) throw new Error(`The voice take ${take} of line ${n} is not here.`);
    const rel = `studio-takes/${path.basename(src)}`; fs.mkdirSync(path.join(dir, "studio-takes"), { recursive: true }); fs.copyFileSync(src, path.join(dir, rel)); map[n] = { id: take, file: rel };
  }
  writeJson(path.join(dir, OV), ov); writeJson(path.join(dir, TAKES), map);
}
const takeFile = (id: string, take: string) => { const d = path.join(videoDir(id), "takes"); const f = fs.existsSync(d) ? fs.readdirSync(d).find((x) => x.replace(/\.[^.]+$/, "") === take) : undefined; return f ? path.join(d, f) : null; };

// ---- build
/** Run the build in `dir` and keep the result as the next version. */
async function build(dir: string, id: string, on: On, signal?: AbortSignal): Promise<{ v: string; rec: Rec }> {
  const p = readProject(dir), t0 = Date.now(); if (p.id !== id) throw new Error(`studio.json says "${p.id}", but this is the video "${id}".`);
  fs.rmSync(path.join(dir, "out"), { recursive: true, force: true }); fs.mkdirSync(path.join(dir, "out")); on("Build", p.commands.build.slice(0, 3).join(" "));
  await runCommand(p.commands.build, { dir, project: p, on, signal }); const buildS = Math.round((Date.now() - t0) / 100) / 10, film = path.join(dir, p.output.video);
  if (!fs.existsSync(film) || !fs.statSync(film).size) throw new Error(`The build ended without an error, but it did not write ${p.output.video}.`);
  readTimeline(path.join(dir, p.output.timeline), dir); // a broken one stops here, before anything is kept
  on("Keep the result"); let n = 1; const root = path.join(videoDir(id), "tree"); fs.mkdirSync(root, { recursive: true });
  for (const f of fs.readdirSync(root)) { const k = Number(f.match(/^v(\d+)$/)?.[1] ?? 0); if (k >= n) n = k + 1; } const v = `v${n}`;
  try {
    copyTree(dir, treeDir(id, v), p); fs.mkdirSync(path.dirname(fileOf(id, v)), { recursive: true }); fs.copyFileSync(film, fileOf(id, v));
    const timeline = readTimeline(path.join(dir, p.output.timeline), treeDir(id, v)), ov = readOv(dir); if (ov.music?.file && inside(ov.music.file)) ov.music.file = path.join(treeDir(id, v), ov.music.file);
    // paths that the build wrote under out/ are not in the kept source
    for (const l of timeline.script) if (l.wav.startsWith(path.join(treeDir(id, v), "out/"))) throw new Error(`Line ${l.n} points at a sound in out/. Keep voice files outside out/, because out/ is made new in each build.`);
    const rec: Rec = { id: v, n, ov, buildS, timeline }; writeJson(recFile(id, v), rec); return { v, rec };
  } catch (e) { fs.rmSync(treeDir(id, v), { recursive: true, force: true }); fs.rmSync(fileOf(id, v), { force: true }); fs.rmSync(recFile(id, v), { force: true }); throw e; }
}
const versionOf = (id: string, r: Rec, parent: string | null, imported = false): Version => ({ id: r.id, n: r.n, label: r.id, file: fileOf(id, r.id), parent, createdAt: now(), current: false, imported, frames: r.timeline.frames });

const bare = (c: Component) => JSON.stringify([c.text, c.label, c.f1 - c.f0, Object.fromEntries(Object.entries(c.props).map(([k, v]) => [k, v.v]))]);
async function changes(id: string, a: Rec, b: Rec, project: ProjectFile, on: On, signal?: AbortSignal): Promise<Change[]> {
  on("Compare with the version before"); const d = await compareFiles({ file: fileOf(id, a.id), t: a.timeline }, { file: fileOf(id, b.id), t: b.timeline }, project.compare, signal);
  const moved = a.timeline.frames !== b.timeline.frames || b.timeline.script.some((l) => { const o = a.timeline.script.find((x) => x.n === l.n); return o && o.f0 !== l.f0; });
  const say = (kind: Change["kind"], [f0, f1]: Range) => {
    const mine = (c: Component) => ["voice", "music", "sfx"].includes(c.track) === (kind === "audio"), old = new Map(a.timeline.components.map((c) => [c.id, c]));
    const names = b.timeline.components.filter((c) => mine(c) && c.f0 < f1 && f0 < c.f1 && (!old.has(c.id) || bare(old.get(c.id)!) !== bare(c))).map((c) => c.text ?? c.label);
    return `${kind === "audio" ? "Sound" : "Picture"} changed${names.length ? `: ${names.slice(0, 3).map((x) => `“${x.slice(0, 50)}”`).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}` : ""}${moved ? "; later parts moved" : ""}`;
  };
  return ([["picture", d.picture], ["audio", d.sound]] as const).flatMap(([kind, rs]) => rs.map((r, i): Change => ({ id: `${b.id}-${kind[0]}${i + 1}`, kind, f0: r[0], f1: r[1], summary: say(kind, r), requested: true, lockHit: false })));
}
async function finish(dir: string, id: string, base: string, on: On, signal?: AbortSignal): Promise<Built> {
  prepare(dir, id, base); const { v, rec } = await build(dir, id, on, signal), list = await changes(id, record(id, base), rec, readProject(dir), on, signal);
  on("Done", `${v}, ${list.length} change${list.length === 1 ? "" : "s"}`); return { version: versionOf(id, rec, base), changes: list };
}

// ---- what the server calls (server/modules.ts Engine)
export const workspace = async (id: string, base: string, job: string) => ({ dir: await newWorkspace(id, base, job) });
export const buildFrom = (dir: string, id: string, base: string, on: On, signal?: AbortSignal) => finish(dir, id, base, on, signal);
export async function applyOverrides(id: string, base: string, ov: Overrides, on: On, signal?: AbortSignal): Promise<Built> {
  const dir = await newWorkspace(id, base, `edit-${Date.now().toString(36)}`);
  try { writeJson(path.join(dir, OV), merge(record(id, base).ov, ov)); return await finish(dir, id, base, on, signal); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
export async function timeline(id: string, v: string) { const t = record(id, v).timeline; return { script: t.script, components: t.components, frames: t.frames }; }

/** The project's own `plan`: the hashes that a build would give, without a build. Null when the project has none. */
async function plan(dir: string, id: string, base: string, signal?: AbortSignal): Promise<Timeline | null> {
  const p = readProject(dir); if (!p.commands.plan) return null; prepare(dir, id, base); fs.mkdirSync(path.join(dir, "out"), { recursive: true });
  await runCommand(p.commands.plan, { dir, project: p, signal }); return readTimeline(path.join(dir, p.output.timeline), dir);
}
const byPlan = (a: Timeline, b: Timeline) => { const n = Math.max(a.frames, b.frames); return a.frameHashes && b.frameHashes ? { picture: ranges((f) => a.frameHashes![f] !== b.frameHashes![f], n), sound: a.soundHashes && b.soundHashes ? ranges((f) => a.soundHashes![f] !== b.soundHashes![f], n) : null } : null; };
/** The exact frames that a changed workspace would alter (inclusive). It throws when the project cannot say; the runner then asks about every lock. */
export async function impactOfWorkspace(dir: string, id: string, base: string, signal?: AbortSignal): Promise<{ picture: Range[]; sound: Range[] }> {
  const t = await plan(dir, id, base, signal), d = t && byPlan(record(id, base).timeline, t); if (!d?.sound) throw new Error("this project has no `plan` command with picture and sound hashes");
  const inc = (l: Range[]) => l.map(([a, b]): Range => [a, b - 1]); return { picture: inc(d.picture), sound: inc(d.sound) };
}
export async function impact(id: string, base: string, ov: Overrides): Promise<Impact> {
  const r = record(id, base), t = r.timeline, p = readProject(treeDir(id, base)), estS = r.buildS || p.estimateS || 30, all = merge(r.ov, ov);
  const answer = (picture: Range[], delta: number): Impact => ({ composeFrames: picture, renderFrames: [], estS, lengthDeltaFrames: delta, locksHit: [], needsOwner: null });
  if (p.commands.plan) {
    const dir = await newWorkspace(id, base, `plan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
    try { writeJson(path.join(dir, OV), all); const x = await plan(dir, id, base), d = x && byPlan(t, x); if (d) return answer(d.picture, x!.frames - t.frames); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // No plan: an estimate from where the parts are
  const out: Range[] = [], parts = (f: (c: Component) => boolean) => { for (const c of t.components) if (f(c)) out.push([c.f0, c.f1]); }; let delta = 0;
  if (ov.grade) out.push([0, t.frames]);
  if (ov.captions) { const { text, ...style } = ov.captions; if (Object.keys(style).length) parts((c) => c.kind === "caption"); if (text) parts((c) => c.id in text); }
  if (ov.graphics) parts((c) => c.id in ov.graphics!);
  for (const [n, s] of Object.entries(ov.gaps ?? {})) { const l = t.script.find((x) => String(x.n) === n), v = l && t.components.find((c) => c.kind === "voice" && c.line === l.n)?.props.gapBeforeS?.v; if (l) out.push([Math.max(0, l.f0 - 1), t.frames]); if (typeof v === "number") delta += Math.round((s - v) * t.fps); }
  for (const n of new Set([...Object.keys(ov.takes ?? {}), ...Object.keys(ov.lines ?? {})])) { const l = t.script.find((x) => String(x.n) === n); if (l) out.push([l.f0, t.frames]); }
  const hit = new Uint8Array(t.frames); for (const [a, b] of out) hit.fill(1, a, b); return answer(ranges((f) => !!hit[f], t.frames, 0), delta);
}
/** True for files whose change makes a long render: the runner shows stills first. */
export const isSlow = (id: string, base: string, file: string) => { const p = readProject(treeDir(id, base)); return !!p.commands.stills && p.slow.some((g) => matches(g, file)); };
export async function stills(dir: string, frames: number[]): Promise<string[]> {
  const p = readProject(dir); if (!p.commands.stills) throw new Error("This project has no `stills` command in studio.json.");
  const rel = "out/stills", out = path.join(dir, rel); fs.mkdirSync(out, { recursive: true }); for (const n of frames) fs.rmSync(path.join(out, `${n}.jpg`), { force: true });
  await runCommand(p.commands.stills, { dir, project: p, vars: { frames: frames.join(","), out: rel } });
  return frames.map((n) => { const f = path.join(out, `${n}.jpg`); if (!fs.existsSync(f)) throw new Error(`The stills command did not write ${rel}/${n}.jpg.`); return f; });
}
/** The voice for a private video: only one that studio.config.json marks as local. Without a name the project uses its own voice, which is safe only while the project has no network. */
function voiceFor(id: string, p: ProjectFile, engine?: string): string | undefined {
  const mf = path.join(DATA(), "manifests", `${id}.json`), open = p.visibility === "public" && (!fs.existsSync(mf) || JSON.parse(fs.readFileSync(mf, "utf8")).visibility === "public"); if (open || (!engine && !p.sandbox.network)) return engine;
  const v = config().models.find((m) => m.kind === "voice" && m.where === "local" && (!engine || m.id === engine)); if (v) return v.id;
  throw new Error(`This video is private, so its words go only to a voice that studio.config.json marks as "where": "local". ${engine ? `"${engine}" is not one.` : "There is none."}`);
}
export async function makeTakes(id: string, base: string, line: number, n: number, o: { text?: string; engine?: string }, on: On, signal?: AbortSignal): Promise<ScriptLine["takes"]> {
  const said = o.text ?? record(id, base).timeline.script.find((l) => l.n === line)?.spoken; if (!said) throw new Error(`There is no line ${line}.`);
  const dir = await newWorkspace(id, base, `takes-${Date.now().toString(36)}`), p = readProject(dir);
  try {
    if (!p.commands.takes) throw new Error("This project cannot make new voice takes yet: studio.json has no `takes` command.");
    const engine = voiceFor(id, p, o.engine), rel = "out/takes", out = path.join(dir, rel); fs.mkdirSync(out, { recursive: true }); on("New voice takes", `${n} for line ${line}`);
    await runCommand(p.commands.takes, { dir, project: p, vars: { line, n, text: said, engine, out: rel }, on, step: "New voice takes", signal });
    const list = JSON.parse(fs.readFileSync(path.join(out, "takes.json"), "utf8")) as { file: string; engine?: string; seed?: number | null; asr?: string; ok?: boolean; lenS?: number }[], keep = path.join(videoDir(id), "takes"), tag = Math.random().toString(36).slice(2, 8); fs.mkdirSync(keep, { recursive: true });
    if (!Array.isArray(list) || !list.length) throw new Error("The takes command made no takes.");
    return list.map((t, k) => { if (!inside(t.file)) throw new Error("takes.json: `file` must be a name inside the takes folder."); const tid = `t${line}-${k + 1}-${tag}`, f = path.join(keep, `${tid}${path.extname(t.file) || ".wav"}`); fs.copyFileSync(path.join(out, t.file), f); return { ...t, id: tid, file: f, engine: t.engine ?? engine, chosen: false }; });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// ---- import
const stepDefaults = (s: any, id: string, i: number): AiStepFull => {
  const start = s.start ?? now(), prompt = String(s.promptText ?? s.prompt ?? ""), out = String(s.outputText ?? s.output ?? ""), one = (t: string) => ({ chars: t.length, preview: t.replace(/\s+/g, " ").trim().slice(0, 240) });
  return { source: "transcript", role: "other", title: `Step ${i + 1}`, scope: "video", model: "not recorded", harness: "not recorded", params: {}, filesRead: [], filesWritten: [], status: "ok", edits: [], ...s, start, end: s.end ?? start, ms: s.ms ?? 0, id: `${id}-${safeId(String(s.id ?? i + 1), "step")}`, ...(s.parentId ? { parentId: `${id}-${s.parentId}` } : {}), prompt: one(prompt), output: one(out), promptText: prompt, outputText: out };
};
/** studio-board.json has paths inside the project. Files are read from the kept version; live logs from the real folder. */
function absolute(x: any, tree: string, src: string, key = ""): any {
  const to = (p: string) => (/^[/~]/.test(p) ? p : path.join(["log", "status", "folder", "pictures"].includes(key) ? src : tree, p));
  if (typeof x === "string") return ["path", "audioPath", "copyAudio", "log", "status", "folder", "pictures"].includes(key) ? to(x) : x;
  if (Array.isArray(x)) return x.map((v) => absolute(v, tree, src, key)); if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, absolute(v, tree, src, k)])); return x;
}
/** Copy a project folder in, build it, and list it on the Home page. Run it again after you changed the folder: that adds a version. */
export async function importProject(folder: string, on: On, signal?: AbortSignal): Promise<VideoManifest> {
  const no = missingPrograms(); if (no) throw new Error(no); if (!fs.existsSync(folder)) throw new Error(`There is no folder ${folder}.`);
  const src = fs.realpathSync(folder), p = readProject(src), id = p.id, home = videoDir(id), mf = path.join(DATA(), "manifests", `${id}.json`), old: VideoManifest | null = fs.existsSync(mf) ? JSON.parse(fs.readFileSync(mf, "utf8")) : null, info = path.join(home, "project.json");
  if (old && fs.existsSync(info) && JSON.parse(fs.readFileSync(info, "utf8")).source !== src) throw new Error(`The id "${id}" is used by another project folder. Change "id" in studio.json.`);
  fs.mkdirSync(home, { recursive: true }); writeJson(info, { source: src }); const dir = path.join(home, "work", "import"); fs.rmSync(dir, { recursive: true, force: true }); on("Copy the project"); copyTree(src, dir, p);
  let rec: Rec; try { if (!fs.existsSync(path.join(dir, OV))) writeJson(path.join(dir, OV), {}); if (!fs.existsSync(path.join(dir, TAKES))) writeJson(path.join(dir, TAKES), {}); rec = (await build(dir, id, on, signal)).rec; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const t = rec.timeline, tree = treeDir(id, rec.id), version = { ...versionOf(id, rec, null, true), current: true, note: old ? "Imported again" : "Imported" }, sf = path.join(tree, "ai-steps.json");
  const raw: any[] = fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, "utf8")) : [], steps = raw.map((s, i) => maskDeep(stepDefaults(s, id, i))), warnings: string[] = [];
  const undated = steps.filter((_, i) => !raw[i].start); if (undated.length) warnings.push(`These AI steps have no "start" in ai-steps.json, so they show the time of the import: ${undated.map((s) => s.title).join(", ")}.`);
  const inTree = (f: string) => (/^[/~]/.test(f) ? f : path.join(tree, f)); for (const s of steps) { s.filesRead = s.filesRead.map(inTree); s.filesWritten = s.filesWritten.map(inTree); } // the same form as the files of the parts and the board
  const refs = stepRefs(id, steps); for (const c of t.components) { const no = c.stepIds.filter((s) => !refs([s]).length); if (no.length) warnings.push(`The part ${c.id} names steps that are not in ai-steps.json: ${no.join(", ")}.`); c.stepIds = refs(c.stepIds); } writeJson(recFile(id, rec.id), rec); recs.delete(recFile(id, rec.id));
  for (const s of steps) writeJson(path.join(DATA(), "steps", `${s.id}.json`), s);
  const board = path.join(tree, "studio-board.json"); if (fs.existsSync(board)) { fs.mkdirSync(path.join(DATA(), "made"), { recursive: true }); const b = absolute(JSON.parse(fs.readFileSync(board, "utf8")), tree, src); for (const n of Array.isArray(b.nodes) ? b.nodes : []) if (Array.isArray(n.stepIds)) n.stepIds = refs(n.stepIds); writeJson(path.join(DATA(), "made", `${id}.json`), b); }
  const m: VideoManifest = { schema: 1, id, title: p.title, visibility: p.visibility, editable: p.editable, fonts: p.fonts, fps: t.fps, w: t.w, h: t.h, frames: t.frames, state: "done", openIssues: [], versions: [...(old?.versions ?? []).map((v) => ({ ...v, current: false })), version],
    script: t.script, components: t.components, recipe: t.recipe, facts: t.facts, steps: steps.map(({ promptText: _p, outputText: _o, edits: _e, systemText: _s, ...s }) => s), ingestedAt: now(), warnings };
  await shotPictures(id, rec); writeJson(mf, m); return m;
}
/** A small picture of the middle of each shot, for the Board. A missing one is not an error. */
async function shotPictures(id: string, r: Rec) {
  const dir = path.join(DATA(), "cache", "made", id), shots = r.timeline.components.filter((c) => c.kind === "shot").slice(0, 60); fs.mkdirSync(dir, { recursive: true });
  const one = async (c: Component) => { const name = `shot-${c.id.replace(/^[a-z0-9]+:/i, "").replace(/[^A-Za-z0-9_-]+/g, "-")}.jpg`; await Bun.spawn(["ffmpeg", "-nostdin", "-v", "error", "-y", "-ss", String((c.f0 + c.f1) / 2 / r.timeline.fps), "-i", fileOf(id, r.id), "-frames:v", "1", "-vf", "scale=360:-2", path.join(dir, name)], { stdout: "ignore", stderr: "ignore" }).exited; };
  for (let i = 0; i < shots.length; i += 4) await Promise.all(shots.slice(i, i + 4).map(one));
}
