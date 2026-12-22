/** Lazy access to the ingest, engine and runner sections. A missing module answers 501; tests inject fakes. */
import fs from "node:fs";
import path from "node:path";
import type { AiStepFull, Change, Experiment, Impact, Job, Lock, Note, NoteStatus, Overrides, RecipeRow, Rule, ScriptLine, Version, VideoManifest } from "../shared/types.ts";
import { HttpError } from "./util.ts";

export type On = (step: string, detail?: string) => void;
export interface Built { version: Version; changes: Change[] }
export interface Engine {
  impact(videoId: string, base: string, ov: Overrides): Promise<Impact>;
  applyOverrides(videoId: string, base: string, ov: Overrides, on: On, signal?: AbortSignal): Promise<Built>;
  makeTakes(videoId: string, base: string, line: number, n: number, opts: { text?: string; engine?: string }, on: On, signal?: AbortSignal): Promise<ScriptLine["takes"]>;
  workspace(videoId: string, base: string, jobId: string): Promise<{ dir: string }>;
  buildFrom(dir: string, videoId: string, base: string, on: On, signal?: AbortSignal): Promise<Built>;
  stills(dir: string, frames: number[]): Promise<string[]>;
  timeline(videoId: string, version: string): Promise<Pick<VideoManifest, "script" | "components" | "frames"> & { settings?: Partial<Record<RecipeRow["key"], string>> }>;
  /** Optional: the frames (inclusive) that a changed workspace would alter, without a build. It throws when it cannot say. */
  impactOfWorkspace?(dir: string, videoId: string, base: string, signal?: AbortSignal): Promise<{ picture: [number, number][]; sound: [number, number][] }>;
  /** Optional: true for a file whose change makes a long render, so stills are shown first. */
  isSlow?(videoId: string, base: string, file: string): boolean;
  /** Optional: build the result again with only the accepted changes. Without it a mixed decision cannot finish. */
  keepChanges?(videoId: string, job: Job, accepted: Change[], on: On, signal?: AbortSignal): Promise<Built>;
}
/** What the server gives the runner for one job. The promise of the call is the job: resolve = ready, throw = failed. */
export interface RunCtx {
  jobId: string; videoId: string; base: string; private: boolean; model?: string; signal: AbortSignal; on: On;
  /** true after the owner answered "Continue" to a job that returned state "needs_owner" (it starts again from the top). */
  confirmed: boolean;
  /** The note's frame as a JPEG path, with its box drawn. */
  frame(note: Note): Promise<string | null>;
  /** Set a note's state, or add an AI reply to its thread. */
  note(noteId: string, p: { status?: NoteStatus; reply?: string }): void;
  /** Call after each recorded AI step: it is linked to the job. */
  onStep(step: AiStepFull): void;
  log(line: string): void;
  /** Merge into the stored job: UPDATABLE fields only (stills, impact, aiStepIds, steps …) and tell the interface. */
  update(patch: Partial<Job>): void;
  /** Show a question (and stills) and wait for "Continue". Frees the video's queue slot while it waits. After a server restart the job starts again from the top, and this returns at once for the question that the owner answered. */
  waitForOwner(question: string, patch?: Partial<Pick<Job, "stills" | "impact">>): Promise<void>;
  rules: Rule[]; locks: Lock[]; manifest: VideoManifest; engine: Engine;
}
/** `state` is optional: without it, resolve means ready. "needs_owner" ends this run and waits for Continue. */
export interface RunResult { state?: "ready" | "needs_owner" | "failed" | "cancelled"; version?: Version; changes?: Change[]; aiStepIds?: string[]; question?: string; error?: string }
export interface ModelInfo { id: string; label: string; where: "cloud" | "local"; can: ("code" | "text" | "tts")[] }
export interface Runner {
  runNotes(job: Job, notes: Note[], ctx: RunCtx): Promise<RunResult | void>;
  rerun(stepId: string, change: { model?: string; prompt?: string; params?: Record<string, unknown> }, ctx: RunCtx): Promise<RunResult | void>;
  startExperiment(exp: Experiment, opts: { models: string[]; prompts: ("same" | "fuller")[] }, ctx: RunCtx): Promise<{ arms: Experiment["arms"] }>;
  record(step: AiStepFull): unknown;
  MODELS: ModelInfo[];
  /** Optional: MODELS with `available` and `why`, checked now. */
  listModels?(): Promise<ModelInfo[]>;
  /** Optional: what a test compared, and what the pick means. */
  experimentInfo?(id: string): Promise<Experiment["info"]>;
  explainPick?(e: Experiment): string;
  /** Optional: the same as Engine.keepChanges, for a notes job. */
  keepChanges?: Engine["keepChanges"];
}
export interface Ingest { mask(text: string): string }
interface Mods { engine: Engine; runner: Runner; ingest: Ingest }

const fakes: Partial<{ [K in keyof Mods]: Partial<Mods[K]> }> = {};
export const inject = (m: typeof fakes) => void Object.assign(fakes, m);
export const isNotBuilt = (e: unknown) => e instanceof HttpError && e.status === 501;
/** The module with the named function or value checked: 501 when it is not merged yet. */
export async function need<K extends keyof Mods>(name: K, fn: keyof Mods[K]): Promise<Mods[K]> {
  let m: any = fakes[name];
  if (!m) { const f = path.join(import.meta.dir, name, "index.ts"); if (!fs.existsSync(f)) throw new HttpError(501, "not built yet"); m = await import(f); }
  if (m[fn] === undefined) throw new HttpError(501, "not built yet");
  return m;
}
/** Secret masking from ingest, when it is merged. */
export async function mask(text: string): Promise<string> { try { return (await need("ingest", "mask")).mask(text); } catch (e) { if (isNotBuilt(e)) return text; throw e; } }
