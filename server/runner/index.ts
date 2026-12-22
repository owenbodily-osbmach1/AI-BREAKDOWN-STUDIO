// The AI runner. The server imports only from here.
import type { AiStepFull, Change, Job } from "../../shared/types.ts";
import { need, type Built, type On } from "../modules.ts";
import { keepNotes, runNotes } from "./notes.ts";
import { record as store } from "./recorder.ts";
import type { RunnerCtx } from "./types.ts";
import type { Credited } from "./credit.ts";

export { runNotes, keepNotes };
export { rerun, type RerunChange } from "./rerun.ts";
export { startExperiment, experimentInfo, explainPick } from "./experiments.ts";
export { runTakes } from "./recorder.ts";
export { MODELS, listModels, PrivateVideoError } from "./models.ts";
export { promptDiff } from "./prompt.ts";
export type { RunnerCtx, RunResult, NoteResult, ModelInfo } from "./types.ts";

/** Store one AI step (secrets are masked). All Studio code that calls a model must end here. */
export async function record(step: AiStepFull): Promise<void> { await store(step); }

/** Mixed decision on a notes job: same arguments as the engine's keepChanges. The changes of one note are one commit, so they are kept or dropped together. */
export async function keepChanges(videoId: string, job: Job, accepted: Change[], on: On, signal: AbortSignal = new AbortController().signal): Promise<Built> {
  const yes = new Set(accepted.map((c) => c.id)), by = new Map<string, boolean[]>(); for (const c of job.changes) { if (!c.noteId) throw new Error("One change does not belong to a note, so it cannot be kept or dropped by itself. Accept all or reject all."); by.set(c.noteId, [...(by.get(c.noteId) ?? []), yes.has(c.id)]); }
  if ([...by.values()].some((v) => v.includes(true) && v.includes(false))) throw new Error("One note made several changes together. Accept all of them or reject all of them.");
  const db = await import("../db.ts"), manifest = await (await import("../manifest.ts")).getManifest(videoId, job.base), engine = await need("engine", "workspace");
  // The owner accepted changes that were marked as in a lock: those locks may change. Any other lock stops the build, as there is no one to ask here.
  const locks = db.listLocks(videoId), approvedLocks = locks.filter((l) => accepted.some((c) => c.lockHit && c.kind === l.kind && c.f0 < l.f1 && l.f0 < c.f1)).map((l) => l.id);
  const ctx: RunnerCtx = { jobId: job.id, videoId, base: job.base, private: manifest.visibility !== "public", model: job.model, confirmed: true, signal, on, log: () => {}, frame: async () => null, note: () => {}, onStep: () => {}, update: () => {}, rules: [], locks, approvedLocks, manifest, engine,
    waitForOwner: async (q) => { throw new Error(`${q.split(" Nothing is rendered yet.")[0]} You did not accept a change there, so I did not build this mix. Accept all, reject all, or use Retry.`); } };
  // A unit is one note, or several notes that changed the same frames (noteIds): rejecting it takes out all of its notes
  const out = new Set(job.changes.filter((c) => !by.get(c.noteId!)![0]).flatMap((c) => (c as Credited).noteIds ?? [c.noteId!]));
  const r = await keepNotes(job, [...out], ctx); if (!r.version) throw new Error("Nothing was left out, so there is nothing to build again."); return { version: r.version, changes: r.changes ?? [] };
}
