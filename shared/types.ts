// AI Breakdown Studio: the types that the server, the engine and the page share.
// Times are INTEGER FRAMES at `fps` unless a name ends in S (seconds). f1 is exclusive.
export type How = "file" | "ai" | "logged" | "missing"; // where a value came from; "missing" renders as "not recorded"
export interface Val<T = string> { v: T | null; how: How; src?: { path: string; line?: number } }

export type TrackId = "picture" | "3d" | "text" | "captions" | "voice" | "music" | "sfx";
export type Kind = "shot" | "model" | "graphic" | "caption" | "voice" | "music" | "sfx";
/** One thing on the timeline that can be clicked, noted, locked or changed. Id is permanent: "vo:09" "cap:09-2" "gfx:title" "shot:opening" "model:robot" "music:1" "sfx:03". */
export interface Component {
  id: string; kind: Kind; track: TrackId; label: string; f0: number; f1: number;
  text?: string;                       // spoken line, caption page or on-screen text
  line?: number;                       // script line number (1-based) for voice + captions
  props: Record<string, Val<any>>;     // everything Inspect shows: font, size, color, animation, seed, engine, licence, credit ...
  files: { path: string; line?: number; endLine?: number; role: "code" | "media" | "data" }[];
  stepIds: string[];                   // AI steps that wrote this part (see AiStep.scope)
  controls: ControlId[];               // direct controls that work with no AI
}
export type ControlId = "text" | "captionStyle" | "graphicStyle" | "music" | "gap" | "take" | "line" | "grade";

export interface Word { w: string; s: number; e: number } // seconds from VIDEO start
export interface ScriptLine {
  n: number; spoken: string; approved?: string; f0: number; f1: number; wav: string; words: Word[];
  takes: { id: string; file: string; engine?: string; seed?: number | null; chosen: boolean; asr?: string; ok?: boolean; lenS?: number }[];
}
/** One AI call or agent run. Old ones come from transcripts, new ones from the recorder. */
export interface AiStep {
  id: string; source: "transcript" | "recorder"; parentId?: string; experimentId?: string; jobId?: string;
  role: "script" | "research" | "voice" | "3d" | "code" | "edit" | "review" | "fix" | "other"; title: string;
  scope: "video" | "file" | "part";    // how specific the prompt was. Most first prompts are "video"
  model: string; harness: string; start: string; end: string; ms: number;
  tokens?: { in: number; out: number; cacheRead: number; cacheWrite: number };
  prompt: { chars: number; preview: string }; output: { chars: number; preview: string }; // full text: GET /api/steps/:id
  params: Record<string, unknown>; filesRead: string[]; filesWritten: string[]; status: "ok" | "failed" | "cancelled";
  // steps made by the Studio only:
  requestedModel?: string;             // what was asked for; `model` is what answered
  filesGiven?: { path: string; why: string; hash?: string }[]; // what was put in the prompt
  baseVersion?: string; baseCommit?: string; // the version and the commit it started from
}
export interface AiStepFull extends AiStep { promptText: string; systemText?: string; outputText: string; edits: { file: string; before?: string; after: string; componentIds: string[] }[];
  promptState?: "cut" | "template" | "rebuilt" | "missing"; // unset: the prompt is the one the AI got
  promptTemplate?: string;              // the code template, when promptText was rebuilt from it or could not be
  answerText?: string;                  // the exact final answer, when the importer knows it (outputText stays the raw text)
  outputState?: "printed";              // outputText is what a helper script printed after it read the answer, not the answer
  view?: StepView;                      // only in GET /api/steps/:id
}
/** Plain view of one step (shared/aiview.ts). */
export interface Where { local: boolean; place: "local" | "cloud" | "unknown"; text: string; short: string }
export interface StepFlag { id: string; level: "red" | "amber" | "green"; text: string }
export interface StepPlain { asked: string; answered: string; by: string; checks?: { level: StepFlag["level"]; text: string; source?: string }[] }
export interface StepView { where: Where; answer: string; thinking: string; log: string; exact: boolean; flags: StepFlag[]; plain: StepPlain | null; size: { prompt: number; answer: number; thinking: number; log: number } }
/** GET /api/videos/:id/ai-use and GET /api/ai-use (all videos). */
export interface AiUse {
  video: string | null; steps: number; local: number; cloud: number; ms: number;
  models: { model: string; where: Where; steps: number; ms: number }[];
  flagged: { id: string; video: string; title: string; model: string; where: Where; level: "red" | "amber"; flags: StepFlag[] }[];
}

export interface RecipeRow { key: "idea" | "hook" | "voice" | "captions" | "font" | "animation" | "lighting" | "render" | "music" | "sfx" | "models3d" | "data" | "checks" | "lead"; label: string; value: Val; controls?: ControlId[] }
export interface Version { id: string; n: number; label: string; file: string; parent: string | null; jobId?: string; createdAt: string; current: boolean; note?: string; imported: boolean; frames: number }
export interface VideoManifest {
  schema: 1; id: string; title: string; visibility: "public" | "private"; editable: boolean; fonts?: string[]; // editable=false: view only. fonts: the caption fonts that the build knows
  fps: number; w: number; h: number; frames: number; state: string; openIssues: string[];
  versions: Version[]; script: ScriptLine[]; components: Component[]; recipe: RecipeRow[];
  facts: { id: string; claim: string; source: string; url?: string; lines: number[] }[]; steps: AiStep[]; ingestedAt: string; warnings: string[];
}
export interface VideoSummary { id: string; title: string; state: string; visibility: "public" | "private"; editable: boolean; frames: number; fps: number; current: string; openNotes: number; runningJobs: number }

export type NoteStatus = "draft" | "queued" | "working" | "ready" | "accepted" | "rejected" | "failed" | "parked" | "closed";
export interface Note {
  id: string; videoId: string; version: string; f0: number; f1: number; frame: number; // frame = playhead when it was made
  targets: string[]; text: string; tags: string[]; verdict: "fix" | "ok" | "question"; // "#idea" notes are status "parked"
  box?: { x: number; y: number; w: number; h: number }; // video pixels
  status: NoteStatus; replies: { by: "owner" | "ai"; text: string; at: string }[]; jobId?: string; createdAt: string; updatedAt: string;
}
export interface Lock { id: string; videoId: string; version: string; kind: "picture" | "audio"; f0: number; f1: number; target?: string; noteId?: string }

/** Direct edits. Merged (deep) onto the base version's overrides. Everything is optional. */
export interface Overrides {
  captions?: { font?: string /* one of VideoManifest.fonts */; sizePx?: number; color?: string; keyColor?: string; y?: number /*0..1*/; animation?: "pop" | "none" | "fade"; text?: Record<string /*cap id*/, string> };
  graphics?: Record<string /*gfx id*/, { text?: string; dx?: number; dy?: number; scale?: number; color?: string; hide?: boolean }>;
  music?: { file?: string; gain?: number; startS?: number };
  gaps?: Record<string /*line n*/, number /*s before the line*/>;
  takes?: Record<string /*line n*/, string /*take id*/>;
  lines?: Record<string /*line n*/, string /*new spoken text; needs a take*/>;
  grade?: { brightness?: number; contrast?: number; saturation?: number; warmth?: number };
}
export interface Impact { composeFrames: [number, number][]; renderFrames: [number, number][]; estS: number; lengthDeltaFrames: number; locksHit: string[]; needsOwner: string | null }
export type JobKind = "edit" | "takes" | "notes" | "picture" | "experiment" | "newvideo";
export type JobState = "queued" | "working" | "needs_owner" | "rendering" | "ready" | "accepted" | "rejected" | "failed" | "cancelled";
export interface Job {
  id: string; videoId: string; kind: JobKind; state: JobState; base: string; result?: string; noteIds: string[]; model?: string;
  steps: { name: string; state: "todo" | "doing" | "done" | "failed" | "waiting"; detail?: string; noteId?: string; ms?: number }[];
  impact?: Impact; stills?: string[]; question?: string; error?: string; log: string[]; aiStepIds: string[];
  changes: Change[]; createdAt: string; updatedAt: string;
}
/** One changed range between base and result, for Compare. Frame n of the base is compared with frame n of the result, so f0/f1 count in both videos
 *  from their own start. After a length change everything behind it counts as changed, and f1 can be past the end of the shorter video. */
export interface Change { id: string; noteId?: string; noteIds?: string[] /* all notes of one unit; noteId is the first */; kind: "picture" | "audio"; f0: number; f1: number; summary: string; requested: boolean; lockHit: boolean; decision?: "accepted" | "rejected"; reason?: string; commit?: string }
export interface Rule { id: string; text: string; fromNote?: string; createdAt: string; enabled: boolean }
export interface Experiment { id: string; videoId: string; target: string; base: string; arms: { id: string; stepId: string /* "" until the pick */; model: string; promptKind: "same" | "fuller" | "hidden" /* until the pick */; outputKind: "text" | "audio" | "stills" | "version"; output: string; ok?: boolean }[]; state: "running" | "ready" | "picked"; pick?: string | "none"; reason?: string; createdAt: string;
  info?: { samples: number; added: string[]; unavailable: string[]; diff: { op: "+" | "-" | " "; text: string }[] } | null; explain?: string } // only in the API answer, after the pick: what the fuller prompt added, and what the pick means
export interface Score { role: string; model: string; promptKind: "same" | "fuller"; picked: number; tried: number }
