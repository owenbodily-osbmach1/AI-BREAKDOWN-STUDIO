// The "AI actions" feed (shared/actions.ts): reads any ACTIONS.jsonl inside the project folder. Read only, never writes.
// GET /api/actions = the logs it found; GET /api/actions/feed?log=&after= = the lines after line n; GET /api/actions/file?log=&path= = a picture
// or a text file of that work (inside the log's folder, named in the log, or named in an output of its STATUS/*.json).
// The file is append only, so a read after the first one parses only the new bytes.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ActionFeed, ActionLine, ActionLog } from "../shared/actions.ts";
import { PRIVATE_NAME, videoIds } from "./manifest.ts";
import { DATA, HttpError, PROJECT, bad, realpathOrNull } from "./util.ts";

export const LOG_NAME = "ACTIONS.jsonl";
const SKIP = new Set(["node_modules", ".git", "frames", "venv", ".venv", "dist", "cache", "out", "renders", "__pycache__"]);
const DEPTH = 5, MAX_BYTES = 64e6;
/** Folders searched for logs: each imported project folder, and STUDIO_ACTION_ROOTS (":"-separated) for tests or other projects. */
const roots = () => [...videoIds().flatMap((id) => { try { return [JSON.parse(fs.readFileSync(path.join(DATA(), "videos", id, "project.json"), "utf8")).source as string]; } catch { return []; } }), ...(process.env.STUDIO_ACTION_ROOTS?.split(":").filter(Boolean) ?? [])];

// ---- finding the logs (a walk of a few folders deep, kept 30 s)
let found: { at: number; key: string; files: string[] } | null = null;
function walk(dir: string, depth: number, out: string[]) {
  let ents: fs.Dirent[]; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.isFile() && e.name === LOG_NAME) out.push(path.join(dir, e.name));
    else if (e.isDirectory() && depth > 0 && !SKIP.has(e.name) && !e.name.startsWith(".")) walk(path.join(dir, e.name), depth - 1, out);
  }
}
function logFiles(): string[] {
  const key = roots().join(":");
  if (!found || found.key !== key || Date.now() - found.at > 30_000) { const out: string[] = []; for (const r of roots()) walk(r, DEPTH, out); found = { at: Date.now(), key, files: [...new Set(out.map((f) => realpathOrNull(f) ?? f))].sort() }; }
  return found.files;
}
/** The id of a log: its path inside the project, or its absolute path when it is under another root. */
export const logId = (abs: string) => (abs.startsWith(PROJECT + path.sep) ? path.relative(PROJECT, abs) : abs);
/** The absolute path of a known log. Anything else is a 404 (the id is never used as a path on its own). */
export function logPath(id: string): string {
  if (!id || id.includes("\0")) bad("log is missing");
  const want = path.isAbsolute(id) ? id : path.resolve(PROJECT, id), real = realpathOrNull(want);
  let hit = logFiles().find((f) => f === real);
  if (!hit && real && path.basename(real) === LOG_NAME) { found = null; hit = logFiles().find((f) => f === real); } // a log made in the last 30 s
  if (!hit) throw new HttpError(404, "no such action log");
  return hit;
}

// ---- reading a log (only the new bytes after the first read)
type Cache = { ino: number; size: number; mtime: number; lines: ActionLine[] };
const caches = new Map<string, Cache>();
const str = (v: unknown, max = 4000) => (typeof v === "string" ? v : v === undefined || v === null ? "" : JSON.stringify(v)).slice(0, max);
export function parseLine(raw: string, n: number): ActionLine {
  try {
    const o = JSON.parse(raw); if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("not an object");
    return { n, ts: str(o.ts, 40), phase: str(o.phase, 40) || "?", actor: str(o.actor, 40) || "?", action: str(o.action, 300), input: str(o.input), output: str(o.output),
      files: Array.isArray(o.files) ? o.files.filter((f: unknown) => typeof f === "string").slice(0, 200) : [], ok: typeof o.ok === "boolean" ? o.ok : null, ...(typeof o.ms === "number" ? { ms: o.ms } : {}) };
  } catch { return { n, ts: "", phase: "?", actor: "?", action: "A line that is not JSON", input: "", output: "", files: [], ok: null, bad: raw.slice(0, 2000) }; }
}
export function readLog(abs: string): ActionLine[] {
  const st = fs.statSync(abs); if (st.size > MAX_BYTES) throw new HttpError(413, "this action log is too large to show");
  let c = caches.get(abs);
  if (!c || c.ino !== st.ino || st.size < c.size) c = { ino: st.ino, size: 0, mtime: 0, lines: [] }; // new or rewritten file: read it all again
  if (st.size > c.size || st.mtimeMs !== c.mtime) {
    const fd = fs.openSync(abs, "r");
    try {
      const buf = Buffer.alloc(st.size - c.size); fs.readSync(fd, buf, 0, buf.length, c.size);
      const end = buf.lastIndexOf(0x0a); // a line that is still being written waits for its newline
      if (end >= 0) {
        const lines = [...c.lines];
        for (const raw of buf.subarray(0, end).toString("utf8").split("\n")) if (raw.trim()) lines.push(parseLine(raw, lines.length + 1));
        c = { ino: st.ino, size: c.size + end + 1, mtime: st.mtimeMs, lines };
      }
    } finally { fs.closeSync(fd); }
    caches.set(abs, c);
  }
  return c.lines;
}
function info(abs: string): ActionLog {
  const st = fs.statSync(abs), dir = path.dirname(abs), lines = readLog(abs).length;
  return { id: logId(abs), title: logId(dir), dir: logId(dir), lines, bytes: st.size, updated: st.mtime.toISOString() };
}

/** GET /api/actions */
export const listLogs = (): ActionLog[] => logFiles().filter((f) => fs.existsSync(f)).map(info);
/** GET /api/actions/feed */
export function feed(id: string, after = 0): ActionFeed {
  const abs = logPath(id), all = readLog(abs), a = Number.isInteger(after) && after > 0 ? after : 0;
  return { log: info(abs), lines: all.slice(a), total: all.length };
}
/** How many lines of a log have this phase, and the time of the last one. */
export function phaseCount(id: string, phase: string): { n: number; last?: string } {
  let abs: string; try { abs = logPath(id); } catch { return { n: 0 }; }
  const ls = readLog(abs).filter((l) => l.phase === phase); return { n: ls.length, ...(ls.length ? { last: ls.at(-1)!.ts } : {}) };
}

// ---- files of the work
const home = (p: string) => (p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);
/** A path as the log or a STATUS file writes it: absolute, "~/…", or inside the log's folder (else inside the project). */
export function resolveIn(dir: string, p: string): string {
  const h = home(p); if (path.isAbsolute(h)) return h;
  const a = path.resolve(dir, h); return fs.existsSync(a) ? a : path.resolve(PROJECT, h);
}
/** The outputs named in the STATUS/*.json files of a log's folder. */
export function statusOutputs(dir: string): string[] {
  const sd = path.join(dir, "STATUS"); let names: string[] = []; try { names = fs.readdirSync(sd).filter((n) => n.endsWith(".json")); } catch { return []; }
  return names.flatMap((n) => { try { const s = JSON.parse(fs.readFileSync(path.join(sd, n), "utf8")); return Array.isArray(s.outputs) ? s.outputs.filter((x: unknown) => typeof x === "string").map((x: string) => resolveIn(dir, x)) : []; } catch { return []; } });
}
/** A file the owner may open from this work: inside the log's folder, named in a line of the log, or named in a STATUS output. Never a private name. */
export function workFile(id: string, p: string): string {
  const abs = logPath(id), dir = path.dirname(abs), want = realpathOrNull(resolveIn(dir, p));
  if (!want || PRIVATE_NAME.test(want) || !fs.statSync(want).isFile()) throw new HttpError(404, "this file is not part of this work");
  if (want.startsWith(dir + path.sep)) return want;
  const named = new Set([...readLog(abs).flatMap((l) => l.files.map((f) => resolveIn(dir, f))), ...statusOutputs(dir)].map((f) => realpathOrNull(f)));
  if (named.has(want)) return want;
  throw new HttpError(404, "this file is not part of this work");
}
export const fileUrlOf = (id: string, abs: string) => `/api/actions/file?log=${encodeURIComponent(id)}&path=${encodeURIComponent(abs)}`;
