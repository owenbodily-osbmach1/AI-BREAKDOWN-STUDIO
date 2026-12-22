// The "What was made" board: the real things a video is built from, and how they go together.
// Contract between server/made.ts (GET /api/videos/:id/made) and ui/src/components/Board.tsx. Types only.
import type { Where } from "./types";

/** Left to right on the board: source data → the program or model that worked on it → what it made → shots → tracks → the final video. */
export type MadeLayer = "source" | "process" | "asset" | "shot" | "track" | "final";

export type MadeKind =
  // source
  | "imagery" | "mapData" | "facts" | "script" | "voiceRef" | "musicLib" | "sfxLib" | "font"
  // process
  | "blender" | "render3d" | "overlay" | "tts" | "mix" | "mux" | "count" | "llm" | "code"
  // asset
  | "model3d" | "mapLayer" | "voice" | "music" | "sfx" | "text" | "captions" | "frames"
  // shot, track, final
  | "shot" | "track" | "video";

/** A file and line the owner can open to change this. `what` says in plain words what changes there. */
export interface ChangeHere { what: string; path: string; line?: number }
/** A setting with its value now, and where it is set. */
export interface Knob { name: string; value: string; path?: string; line?: number }
/** Where a process runs. Same `place` words as the AI view, plus cpu, web (downloaded) and none (hand-made file). */
export interface RunsOn { local: boolean; place: Where["place"] | "cpu" | "web" | "none"; text: string }

export interface MadeItem { id: string; title: string; f0?: number; f1?: number; thumb?: string; audio?: string; componentId?: string; text?: string }

export interface MadeNode {
  id: string;                 // "src:photos", "proc:blender", "asset:model:robot", "shot:robot", "track:voice", "final"
  layer: MadeLayer;
  kind: MadeKind;
  title: string;              // short, plain: "Robot (3D)"
  sub?: string;               // one line under the title: "3 parts · on screen 2.0-5.5 s"
  what: string;               // plain words: what this is
  how?: string;               // plain words: how it was made (which program, which model, which data)
  thumb?: string;             // URL of a small picture (server-made, from the Studio cache)
  audio?: string;             // URL of a sound to play
  f0?: number; f1?: number;   // frames in the video where it shows or plays
  componentIds: string[];     // manifest parts this node stands for (click → select on the timeline)
  stepIds: string[];          // AI steps that wrote it or its code ("who made it")
  files: { path: string; line?: number; role: "code" | "media" | "data" }[];
  runs?: RunsOn;              // processes: where it ran
  knobs?: Knob[];             // processes and assets: the settings that shaped it
  change: ChangeHere[];       // where to change it. Never empty for a process.
  rerun?: string;             // the command that builds it again (shown, never run by the board)
  items?: MadeItem[];         // grouped things: 10 voice lines, 28 sound effects, 50 caption pages
  work?: MadeWork;            // work in progress with an action log: read live from its STATUS file and ACTIONS.jsonl
  show?: MadeShow;            // a test result to look at: pictures, a 3D model to turn, a caption
  opens?: "actions"; // the side panel has a button that opens this Board view
}

/** Pictures and a 3D model (.glb) of a test, served through the action log's file route (GET /api/actions/file). Missing files are left out. */
export interface MadeShow {
  caption?: string;
  pictures: { url: string; path: string }[];
  models: { url: string; path: string; title: string; mb: number; note?: string; clean?: { url: string; path: string; mb: number; note?: string } }[]; // clean: a cleaned copy (the viewer offers "Raw AI output" | "Cleaned")
}

/** A phase of work that writes STATUS/<phase>.json and lines in an ACTIONS.jsonl (shared/actions.ts). Read on each board load. */
export interface MadeWork {
  log: string;                // the log id (path inside the project): opens the AI actions feed
  phase: string;              // "A", "B", …: the feed filter
  folder: string;             // its folder (absolute)
  statusPath: string;         // its STATUS file (absolute; it may not exist yet)
  state: "done" | "running" | "blocked" | "waiting" | string; // from the STATUS file; "running" when only the log has lines; "waiting" when neither
  summary?: string;
  outputs: string[];          // absolute paths from the STATUS file
  blockers: string[];
  actions: number;            // lines of this phase in the log
  lastAction?: string;        // ISO time of the last one
  pictures: { url: string; path: string }[]; // photos and mesh renders: STATUS outputs first, then the newest in the folder
  updated?: string;           // when the STATUS file was written
}

export type MadeEdgeKind = "feeds" | "makes" | "in" | "onto";
// feeds: source → process. makes: process → asset. in: asset → shot (the asset is seen in that shot). onto: asset/shot → track, track → final.
export interface MadeEdge { id: string; source: string; target: string; kind: MadeEdgeKind; label?: string }

/** One prompt block for the "Who made it" view: the plain "Asked" line, and where the full prompt lives. */
export interface PromptCard { stepId: string; asked: string | null; by: string | null; model: string; where: Where; promptChars: number; promptFile?: string }

export interface MadeBoard {
  videoId: string;
  nodes: MadeNode[];
  edges: MadeEdge[];
  prompts: PromptCard[];
  /** Plain notes on what the board could not find or had to guess. Shown in the side panel, never hidden. */
  gaps: string[];
}
