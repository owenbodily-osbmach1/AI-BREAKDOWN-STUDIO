import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import type { Change } from "../shared/types.ts";
export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
export const bad = (m: string): never => { throw new HttpError(400, m); };
/** Programs that every import and every page needs. Null when they are there, else what to tell the person. */
export function missingPrograms(): string | null {
  const no = ["ffmpeg", "ffprobe", "git"].filter((p) => !Bun.which(p, { PATH: process.env.PATH ?? "" }));
  return no.length ? `${no.join(", ")} not found. Install ffmpeg (it brings ffprobe) and git, for example: sudo apt install ffmpeg git. Then try again.` : null;
}
export const now = () => new Date().toISOString();
export const newId = (p: string) => `${p}-${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
/** Data folder. Read on each call, so a test can set STUDIO_DATA before it opens the server. */
export function DATA(): string {
  if (process.env.STUDIO_DATA) return path.resolve(process.env.STUDIO_DATA);
  if (process.env.NODE_ENV === "test") throw new Error("a test must set STUDIO_DATA to a temp folder");
  return path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local/share"), "ai-video-studio");
}
/** The Studio's own folder. A relative path in a manifest starts here; the importer writes absolute paths. */
export const PROJECT = path.resolve(import.meta.dir, "..");
export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,150}$/;
export const safeId = (id: string, what: string): string => (SAFE_ID.test(id) && !id.includes("..") ? id : bad(`bad ${what} id`));
export const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;
export function writeAtomic(file: string, data: string | Uint8Array, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`; fs.writeFileSync(tmp, data, { mode }); fs.renameSync(tmp, file);
}
export const realpathOrNull = (p: string): string | null => { try { return p.includes("\0") ? null : fs.realpathSync(p); } catch { return null; } };

/** The one rule for step ids. A project writes its own ids ("picture"); the Studio keeps each step as "<video>-picture". Both forms point at the same step; an id without a step gives nothing. */
export function stepRefs(videoId: string, steps: { id: string }[]): (refs: string[]) => string[] {
  const known = new Set(steps.map((s) => s.id)); return (refs) => [...new Set(refs.flatMap((r) => (known.has(`${videoId}-${r}`) ? [`${videoId}-${r}`] : known.has(r) ? [r] : [])))];
}
/** Does this change belong to that note? Notes that could not be built apart share their changes (`noteIds`); `noteId` is the first of them. */
export const ofNote = (c: Pick<Change, "noteId" | "noteIds">, noteId: string) => (c.noteIds ?? (c.noteId ? [c.noteId] : [])).includes(noteId);
