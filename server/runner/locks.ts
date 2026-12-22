// Locked ranges are checked BEFORE anything is rendered. A change that may reach a lock waits for the owner.
// The engine says which base frames the workspace would really change (impactOfWorkspace), without a render.
// When it cannot say, every lock is asked: a question costs one click, a changed lock costs trust.
import type { Lock, Overrides } from "../../shared/types.ts";
import { git } from "./git.ts";
import type { NoteResult, RunnerCtx } from "./types.ts";
import { merge } from "./overrides.ts";

export const OVERRIDES_FILE = "overrides.json";
type R = [number, number];
/** Half-open frame ranges [a, b) of the base that may change. */
export interface Reach { picture: R[]; audio: R[]; why?: string }
/** Engine.impactOfWorkspace (server/engine/index.ts). Frames are inclusive. */
export type ImpactOfWorkspace = (dir: string, videoId: string, baseVersion: string, signal?: AbortSignal) => Promise<{ picture: [number, number][]; sound: [number, number][] }>;
const END = Number.MAX_SAFE_INTEGER;
const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;

/** The settings of the finished notes together, or null when there are none. */
export const patchOf = (rs: Pick<NoteResult, "outcome" | "kind" | "patch">[]) => { const p = rs.filter((r) => r.outcome === "done" && r.kind === "overrides" && r.patch); return p.length ? p.reduce((o, r) => merge(o, r.patch), {} as Overrides) : null; };

/** The engine's answer: which base frames of picture and sound the workspace as it is now would change. A reason instead when it cannot say. */
async function ask(ctx: RunnerCtx, dir: string): Promise<Reach | string> {
  const fn = (ctx.engine as { impactOfWorkspace?: ImpactOfWorkspace }).impactOfWorkspace;
  if (typeof fn !== "function") return "The engine cannot tell yet which frames this change reaches";
  try {
    const r = await fn.call(ctx.engine, dir, ctx.videoId, ctx.base, ctx.signal), ok = (x: unknown): x is [number, number][] => Array.isArray(x) && x.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && p[0] <= p[1]);
    if (!ok(r?.picture) || !ok(r?.sound)) return "The engine gave no clear answer about the frames this change reaches";
    const open = (l: [number, number][]) => l.map(([a, b]): R => [a, b + 1]); return { picture: open(r.picture), audio: open(r.sound) };
  } catch (e) {
    if (ctx.signal.aborted) throw e;
    return `The engine could not work out which frames this change reaches (${String((e as Error).message).slice(0, 200)})`;
  }
}
/** The engine's answer, or null when it cannot say. */
export const exactReach = async (ctx: RunnerCtx, dir: string) => { const r = await ask(ctx, dir); return typeof r === "string" ? null : r; };
/** For the lock check: when the engine cannot say, every frame counts. */
export async function reach(ctx: RunnerCtx, dir: string): Promise<Reach> {
  const r = await ask(ctx, dir); return typeof r === "string" ? { picture: [[0, END]], audio: [[0, END]], why: `${r}, so every lock counts.` } : r;
}

export const locksIn = (locks: Lock[], r: Reach) => locks.filter((l) => r[l.kind].some(([a, b]) => overlaps(a, b, l.f0, l.f1)));
const time = (f: number, fps: number) => { const s = Math.max(0, f) / fps; return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`; };
export const lockWords = (l: Lock, fps: number) => `the ${l.kind === "picture" ? "picture" : "sound"} from ${time(l.f0, fps)} to ${time(l.f1, fps)}${l.target ? ` (${l.target})` : ""}`;
/** The code and settings in the workspace now. An approval holds only for this exact content. */
export const treeOf = async (dir: string) => (await git(dir, ["rev-parse", "HEAD^{tree}"])).trim();
export const approvalKey = (lockId: string, tree: string) => `${lockId}@${tree}`;

/**
 * Stop before rendering when the workspace may change a locked range, and wait for the owner. `approved` holds lock ids that
 * may change (a mixed accept of changes the owner saw) and keys "lock@tree" that the owner let through for this exact content.
 * New keys are added after their yes. Returns the locks that the change may reach.
 */
export async function guardLocks(ctx: RunnerCtx, dir: string, approved = new Set<string>(ctx.approvedLocks ?? [])): Promise<Lock[]> {
  if (!ctx.locks.length) return [];
  ctx.on("Check the locks"); const r = await reach(ctx, dir), tree = await treeOf(dir), hit = locksIn(ctx.locks, r), ask = hit.filter((l) => !approved.has(l.id) && !approved.has(approvalKey(l.id, tree)));
  if (r.why) ctx.log(r.why);
  if (!ask.length) return hit;
  const fps = ctx.manifest.fps, q = `${r.why ? `${r.why} ` : ""}This change may alter ${ask.length === 1 ? "a locked range" : `${ask.length} locked ranges`}: ${ask.map((l) => lockWords(l, fps)).join("; ")}. Nothing is rendered yet. Shall I render it anyway?`;
  await ctx.waitForOwner(q);
  if (ctx.signal.aborted) throw Object.assign(new Error("Stopped."), { name: "AbortError" });
  for (const l of ask) approved.add(approvalKey(l.id, tree)); return hit;
}
