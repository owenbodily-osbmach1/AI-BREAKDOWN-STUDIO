// The "AI actions" feed: one line per local-model call or tool run, read from a project's ACTIONS.jsonl (append only).
// Contract between server/actions.ts (GET /api/actions, /api/actions/feed, /api/actions/file) and ui/src/components/ActionsFeed.tsx. Types only.
// The line format is set in docs/PROJECT-CONTRACT.md; any project may write one.

/** One line of an ACTIONS.jsonl, as the server reads it. `n` = line number (1 = first). A line that is not JSON keeps its text in `bad`. */
export interface ActionLine {
  n: number;
  ts: string;            // ISO time, as written
  phase: string;         // "A".."D", "S" (scribe), or any word
  actor: string;         // a model id or any word
  action: string;        // short verb phrase
  input: string;         // prompt or command (the writer trims it to 500 characters)
  output: string;        // result summary or file paths
  files: string[];       // paths it read or wrote
  ok: boolean | null;    // null = not written
  ms?: number;           // how long it took, when written
  bad?: string;          // the raw text of a line that could not be read
}

/** A log file the Studio knows. `id` = its path (absolute, or inside the Studio folder). */
export interface ActionLog { id: string; title: string; dir: string; lines: number; bytes: number; updated: string }

/** GET /api/actions/feed?log=<id>&after=<n>: the lines after line n (all lines when n is 0), and the counts of the whole file. */
export interface ActionFeed { log: ActionLog; lines: ActionLine[]; total: number }
