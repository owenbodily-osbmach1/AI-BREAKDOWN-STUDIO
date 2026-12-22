/** Manifests from ingest, joined with what the Studio added: versions, the current pointer, takes and recorded steps. Also the file allow-list. */
import fs from "node:fs";
import path from "node:path";
import type { Component, ScriptLine, Version, VideoManifest, VideoSummary } from "../shared/types.ts";
import * as db from "./db.ts";
import { emit } from "./events.ts";
import { isNotBuilt, need, type Engine } from "./modules.ts";
import { DATA, HttpError, PROJECT, SAFE_ID, ofNote, safeId, stepRefs } from "./util.ts";

const cache = new Map<string, { key: string; m: VideoManifest }>();
/** The stored manifest. The object is shared: never change it. */
export function rawManifest(id: string): VideoManifest {
  const f = path.join(DATA(), "manifests", `${safeId(id, "video")}.json`);
  let st: fs.Stats; try { st = fs.statSync(f); } catch { throw new HttpError(404, "no such video"); }
  const key = `${f}:${st.mtimeMs}:${st.size}`, hit = cache.get(id); if (hit?.key === key) return hit.m;
  const m = JSON.parse(fs.readFileSync(f, "utf8")) as VideoManifest; if (m.schema !== 1 || m.id !== id) throw new HttpError(500, `manifests/${id}.json is not a valid manifest`);
  cache.set(id, { key, m }); return m;
}
export const videoIds = (): string[] => { try { return fs.readdirSync(path.join(DATA(), "manifests")).filter((f) => f.endsWith(".json") && SAFE_ID.test(f.slice(0, -5))).map((f) => f.slice(0, -5)).sort(); } catch { return []; } };

export function versions(id: string): Version[] {
  const raw = rawManifest(id), list = [...raw.versions, ...db.listVersions(id).filter((v) => !raw.versions.some((r) => r.id === v.id))];
  const ptr = db.currentVersion(id), cur = (ptr && list.some((v) => v.id === ptr) ? ptr : null) ?? raw.versions.find((v) => v.current)?.id ?? list.at(-1)?.id;
  return list.map((v) => ({ ...v, current: v.id === cur }));
}
export const currentOf = (id: string): Version => { const v = versions(id).find((v) => v.current); if (!v) throw new HttpError(409, "this video has no finished version"); return v; };
export const getVersion = (id: string, v?: string | null): Version => { if (!v) return currentOf(id); const x = versions(id).find((k) => k.id === v); if (!x) throw new HttpError(404, "no such version"); return x; };

const timelines = new Map<string, Awaited<ReturnType<Engine["timeline"]>>>(); // a version never changes after it is written
export async function getManifest(id: string, version?: string | null): Promise<VideoManifest> {
  const raw = rawManifest(id), vs = versions(id), v = version ? getVersion(id, version) : vs.find((x) => x.current), warnings = [...raw.warnings];
  let { script, components, frames, recipe } = raw;
  const described = raw.versions.find((x) => x.current)?.id; // ingest describes the version that was current on disk
  if (v && v.id !== described) {
    frames = v.frames; const key = `${DATA()}|${id}|${v.id}`;
    let t = timelines.get(key);
    if (!t) try { t = await (await need("engine", "timeline")).timeline(id, v.id); timelines.set(key, t); } catch (e: any) { if (!v.imported && !isNotBuilt(e)) throw e; }
    if (t) { ({ script, components, frames } = t); const say = t.settings ?? {}; recipe = recipe.map((r) => (say[r.key] ? { ...r, value: { ...r.value, v: `${r.value.v ?? "not recorded"} Changed in ${v.id}: ${say[r.key]}.` } } : r)); } else warnings.push(`The parts and the script shown are from version ${described}. ${v.id} has no timeline of its own.`);
  }
  if (v) { // takes made for this version or one of its parents
    const line = new Set<string>(); for (let p: Version | undefined = v; p && !line.has(p.id); p = vs.find((x) => x.id === p!.parent)) line.add(p.id);
    const extra = db.listTakes(id).filter((t) => line.has(t.version));
    if (extra.length) script = script.map((l) => ({ ...l, takes: [...l.takes, ...extra.filter((e) => e.line === l.n && !l.takes.some((t) => t.id === e.take.id)).map((e) => e.take)] }));
  }
  const rec = db.recordedSteps(id), steps = [...raw.steps, ...rec.map((r) => r.step).filter((s) => !raw.steps.some((x) => x.id === s.id))];
  const refs = stepRefs(id, steps); components = components.map((c) => ({ ...c, stepIds: refs(c.stepIds) })); // a version built in the Studio has the project's own ids
  if (rec.some((r) => r.components.length)) components = components.map((c) => { const more = rec.filter((r) => r.components.includes(c.id) && !c.stepIds.includes(r.step.id)).map((r) => r.step.id); return more.length ? { ...c, stepIds: [...c.stepIds, ...more] } : c; });
  return { ...raw, versions: vs, script, components, frames, recipe, steps, warnings };
}
/** What Home says about the runs of a video: waiting for the owner (a question, or a result to compare), AI at work, or a direct change at work. */
export interface JobCounts { runningJobs: number; waitingJobs: number; aiJobs: number; directJobs: number }
const AI = ["notes", "experiment", "newvideo"];
function jobCounts(id: string): JobCounts {
  const js = db.jobsIn("queued", "working", "rendering", "needs_owner", "ready").filter((j) => j.videoId === id), run = js.filter((j) => j.state !== "ready");
  return { runningJobs: run.length, waitingJobs: js.filter((j) => j.state === "needs_owner" || (j.state === "ready" && !!j.result && j.changes.some((c) => !c.decision))).length, aiJobs: run.filter((j) => j.state !== "needs_owner" && AI.includes(j.kind)).length, directJobs: run.filter((j) => j.state !== "needs_owner" && !AI.includes(j.kind)).length };
}
export function summaries(): (VideoSummary & JobCounts)[] {
  return videoIds().flatMap((id) => { try {
    const m = rawManifest(id), cur = versions(id).find((v) => v.current);
    return [{ id, title: m.title, state: m.state, visibility: m.visibility, editable: m.editable, frames: cur?.frames ?? m.frames, fps: m.fps, current: cur?.id ?? "", openNotes: db.listNotes(id).filter(isOpen).length, ...jobCounts(id) }];
  } catch (e) { console.error(`manifest ${id}:`, e); return []; } });
}
export const isOpen = (n: { status: string; verdict: string }) => n.verdict !== "ok" && ["draft", "queued", "working", "ready", "failed"].includes(n.status);

// ---- current pointer. Open notes move with it; each one is placed again from where the owner made it, by its target part.
export async function setCurrent(id: string, version: string): Promise<VideoManifest> {
  getVersion(id, version); const to = await getManifest(id, version);
  const moves: [string, Parameters<typeof db.updateNote>[1]][] = [], byId = new Map(to.versions.map((v) => [v.id, v]));
  /** Is the result of that job inside the version on screen: the version itself or one of its parents. */
  const inside = (v: string) => { for (let x: string | null = version, i = 0; x && i < 1000; x = byId.get(x)?.parent ?? null, i++) if (x === v) return true; return false; };
  for (const n0 of db.listNotes(id)) {
    let n = n0; const j = n.jobId ? (() => { try { return db.getJob(n.jobId!); } catch { return null; } })() : null, mine = j?.changes.filter((c) => ofNote(c, n.id)) ?? [];
    // undo: the accepted change is not in this version, so the note is open again. Forward again: it is done again.
    if (j?.state === "accepted" && j.result && (!mine.length || mine.every((c) => c.decision === "accepted"))) {
      if (n.status === "accepted" && !inside(j.result)) { n = { ...n, status: "draft" }; moves.push([n.id, { status: "draft" }]); }
      else if (n.status === "draft" && inside(j.result)) { moves.push([n.id, { status: "accepted" }]); continue; }
    }
    if ((!isOpen(n) && n.status !== "parked") || n.version === version || ["queued", "working"].includes(n.status)) continue;
    const o = db.noteOrigin(n.id); let d = 0;
    if (o.version !== version && n.targets.length) { const from = await getManifest(id, o.version).catch(() => null); const find = (m: { components: Component[] } | null) => m?.components.find((c) => c.id === n.targets[0]); const a = find(from), b = find(to); if (a && b) d = b.f0 - a.f0; }
    const at = (f: number) => Math.max(0, Math.min(to.frames - 1, f + d)), f0 = at(o.f0);
    moves.push([n.id, { version, f0, f1: Math.max(f0 + 1, Math.min(to.frames, o.f1 + d)), frame: at(o.frame) }]);
  }
  db.transaction(() => { db.setCurrentVersion(id, version); for (const [nid, p] of moves) db.updateNote(nid, p); });
  emit("video", id, { current: version }); if (moves.length) emit("notes", id, { carried: [...new Set(moves.map((m) => m[0]))] });
  return getManifest(id);
}

// ---- files. A path is served only if its real path is the real path of one listed in the manifest, and is inside the allowed roots.
let rootMemo: { key: string; roots: string[] } | null = null;
/** The folders the videos were imported from: linked media stays there. */
const sources = (): string[] => videoIds().flatMap((id) => { try { return [JSON.parse(fs.readFileSync(path.join(DATA(), "videos", id, "project.json"), "utf8")).source as string]; } catch { return []; } });
const rootsOf = (): string[] => { const key = `${DATA()}|${videoIds().join()}`; if (rootMemo?.key !== key) rootMemo = { key, roots: findRoots() }; return rootMemo.roots; };
const findRoots = () => [DATA(), ...sources(), ...(process.env.STUDIO_ROOTS?.split(":").filter(Boolean) ?? [])].map((r) => { try { return fs.realpathSync(r); } catch { return r; } });
export const PRIVATE_NAME = /(^|\/)(\.env[^/]*|token|[^/]*\.(pem|key|db|db-wal|db-shm)|\.ssh|\.git|[^/]*(secret|credential)[^/]*)(\/|$)/i;
export function realInside(p: string): string | null {
  if (p.includes("\0")) return null;
  let real: string; try { real = fs.realpathSync(path.resolve(PROJECT, p)); } catch { return null; }
  return rootsOf().some((r) => real.startsWith(r + path.sep)) && !PRIVATE_NAME.test(real) ? real : null;
}
function listed(m: VideoManifest): Set<string> {
  const s = new Set<string>(), add = (p?: string | null) => { if (p) s.add(p); };
  const takes = (l: ScriptLine) => { add(l.wav); for (const t of l.takes) add(t.file); };
  for (const c of m.components) { for (const f of c.files) add(f.path); for (const p of Object.values(c.props)) add(p.src?.path); }
  m.script.forEach(takes); for (const r of m.recipe) add(r.value.src?.path); for (const v of m.versions) add(v.file);
  for (const st of m.steps) for (const f of [...st.filesRead, ...st.filesWritten]) add(f);
  for (const t of db.listTakes(m.id)) add(t.take.file);
  return s;
}
export async function allowedFile(id: string, p: string, version?: string | null): Promise<string> {
  const want = realInside(p); if (!want) throw new HttpError(404, "this file is not part of the video");
  for (const m of [await getManifest(id, version), rawManifest(id)]) for (const l of listed(m)) if (realInside(l) === want) return want;
  throw new HttpError(404, "this file is not part of the video");
}
