// Which note made which change: by what each note's own commit changes, alone on the base (impactOfWorkspace), never by place or order.
// Notes that change the same frames, or whose commits cannot be built apart, become one unit: one answer covers them all (shared/units.ts).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Change, Overrides } from "../../shared/types.ts";
import { merge } from "./overrides.ts";
import { git, head } from "./git.ts";
import { exactReach, type Reach } from "./locks.ts";
import type { RunnerCtx } from "./types.ts";

/** One commit in the built workspace and the notes it carries (a re-run's earlier notes come as one commit). */
export interface Piece { noteIds: string[]; commit: string; patch?: Overrides /* a settings note: its patch, put on the base by itself */ }
/** Who made a change. `noteId` is the unit (the first note of it), `noteIds` every note in that unit. */
export interface Credit { noteId?: string; noteIds: string[]; commit?: string }
export type Credited = Change & { noteIds?: string[] };

/** What one note changes when it is the only change on the base, or why that cannot be told.
 *  Settings notes are merged into the base settings: their commits all touch overrides.json, so a replay of the commit would clash with the note before it. */
async function alone(ctx: RunnerCtx, dir: string, start: string, p: Piece): Promise<Reach | string> {
  const back = await head(dir);
  try {
    await git(dir, ["checkout", "-q", "-f", "--detach", start]);
    if (p.patch) { const f = join(dir, OVERRIDES_FILE); let now: Overrides = {}; try { now = JSON.parse(readFileSync(f, "utf8")); } catch { /* none yet */ } writeFileSync(f, `${JSON.stringify(merge(now, p.patch), null, 1)}\n`); }
    else try { await git(dir, ["cherry-pick", "--allow-empty", "--keep-redundant-commits", p.commit]); } catch { await git(dir, ["cherry-pick", "--abort"], { ok: [1, 128] }); return "its code does not apply without an earlier note's code"; }
    return (await exactReach(ctx, dir)) ?? "the engine could not say which frames it changes";
  } finally { await git(dir, ["checkout", "-q", "-f", "--detach", back]); }
}
const OVERRIDES_FILE = "overrides.json";

const meet = (r: [number, number][], a: number, b: number) => r.some(([x, y]) => x < b && a < y);
/** The note unit of every change, in the same order as `changes`. */
export async function credit(ctx: RunnerCtx, dir: string, start: string, pieces: Piece[], changes: Change[]): Promise<Credit[]> {
  if (!pieces.length) return changes.map(() => ({ noteIds: [] }));
  const reach: (Reach | null)[] = [], why: string[] = [];
  for (const p of pieces) { const r = pieces.length === 1 ? null : await alone(ctx, dir, start, p); if (typeof r === "string") why.push(`note ${p.noteIds.join(" + ")}: ${r}`); reach.push(typeof r === "string" ? null : r); }
  if (why.length) ctx.log(`The changes of this job cannot be split by note, so one answer covers all of them. Why: ${why.join("; ")}.`);
  const up = pieces.map((_, i) => i), find = (i: number): number => (up[i] === i ? i : (up[i] = find(up[i]))), join = (a: number, b: number) => { const x = find(a), y = find(b); if (x !== y) up[Math.max(x, y)] = Math.min(x, y); };
  const known = reach.every(Boolean), owners = changes.map((c) => {
    if (pieces.length === 1) return [0];
    if (!known) return pieces.map((_, i) => i); // one commit cannot be told apart: the whole job is one answer
    const o = pieces.flatMap((_, i) => (meet(reach[i]![c.kind === "audio" ? "audio" : "picture"], c.f0, c.f1) ? [i] : []));
    if (!o.length) ctx.log(`No single note explains the ${c.kind} change at frames ${c.f0}-${c.f1 - 1}, so it belongs to all notes of this job.`);
    return o.length ? o : pieces.map((_, i) => i); // the engine did not expect this change from any single note: it came from them together
  });
  for (const o of owners) for (const i of o) join(o[0], i);
  return owners.map((o) => {
    const unit = pieces.flatMap((p, i) => (find(i) === find(o[0]) ? [i] : [])), notes = unit.flatMap((i) => pieces[i].noteIds);
    return { noteId: notes[0], noteIds: notes, commit: pieces[unit.at(-1)!].commit }; // the newest commit of the unit; it is on the branch that was built
  });
}
