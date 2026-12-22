// Section E: what the AI runner needs from its caller, and what it gives back.
import type { AiStep, AiStepFull, Change, Job, Note, Overrides, Version } from "../../shared/types.ts";

import type { Engine, On, RunCtx } from "../modules.ts";
export type { Engine, On };

/** What the server gives (RunCtx), plus hooks that only tests and scripts need. */
export interface RunnerCtx extends RunCtx {
  findNote?: (noteId: string) => Note | null;                     // default: studio.db; read again after a question
  call?: ModelCaller;                                             // tests: a fake model
  jobsOf?: (videoId: string) => Job[];                            // tests: earlier jobs; default: studio.db
  approvedLocks?: string[];                                       // locks the owner already let this change through (a mixed accept)
}

export interface ModelInfo { id: string; label: string; where: "cloud" | "local"; can: ("code" | "text" | "tts")[]; available?: boolean; why?: string }
export interface FileGiven { path: string; why: string; hash?: string }
export interface ModelRequest {
  model: string; system?: string; prompt: string; images?: string[];
  cwd?: string;                                                   // set = a file-editing agent in this folder (Claude only)
  params?: { effort?: string; temperature?: number; maxTokens?: number; seed?: number; timeoutMs?: number };
  signal?: AbortSignal; onEvent?: (line: string) => void;
}
export interface ModelReply {
  text: string; served: string; status: AiStep["status"]; error?: string; ms: number;
  tokens?: AiStep["tokens"]; filesRead?: string[]; harness: string; raw?: string; meta?: Record<string, unknown>;
}
export type ModelCaller = (req: ModelRequest) => Promise<ModelReply>;

/** Who asks, and for which video. `visibility` is required: the private-video check must never be skipped by accident. */
export interface StepMeta {
  videoId: string; visibility: "public" | "private"; role: AiStep["role"]; title: string; scope?: AiStep["scope"];
  jobId?: string; parentId?: string; experimentId?: string; noteId?: string; componentIds?: string[];
  base?: { version: string; commit?: string; prePatch?: string };  // enough to make the same inputs again
  filesGiven?: FileGiven[]; extra?: Record<string, unknown>; source?: Pick<RunnerCtx, "call" | "onStep">;
}

export type NoteOutcome = "done" | "failed" | "skipped";
export interface NoteResult { noteId: string; outcome: NoteOutcome; kind?: "overrides" | "code"; commit?: string; reply: string; stepIds: string[]; patch?: Overrides; files?: string[]; tries: number }
/** `notes` says what happened to each note: a job can be ready while one of its notes failed. */
export interface RunResult { version?: Version; changes?: Change[]; aiStepIds: string[]; notes?: NoteResult[]; message?: string }
