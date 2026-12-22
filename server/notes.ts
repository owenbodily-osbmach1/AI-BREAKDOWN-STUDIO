/** Notes: validation, the life cycle rules, and notes.md (everything a coding agent needs to act on a note). */
import type { Component, Note, Val, VideoManifest } from "../shared/types.ts";
import * as db from "./db.ts";
import { emit } from "./events.ts";
import { getManifest, getVersion, isOpen, rawManifest } from "./manifest.ts";
import { frameJpg } from "./media.ts";
import { HttpError, bad, newId, now } from "./util.ts";

const MAX_TEXT = 5000;
const str = (v: unknown, what: string, max = MAX_TEXT): string => (typeof v !== "string" ? bad(`${what} must be text`) : v.length > max ? bad(`${what} is too long (max ${max})`) : v.trim());
const strings = (v: unknown, what: string): string[] => (Array.isArray(v) && v.length <= 50 && v.every((x) => typeof x === "string" && x.length <= 200) ? [...new Set(v as string[])] : bad(`${what} must be a list of texts`));
const int = (v: unknown, what: string): number => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : bad(`${what} must be a number`));
const tagsIn = (t: string) => [...t.matchAll(/(?:^|\s)#([\p{L}][\p{L}\d_-]*)/gu)].map((m) => m[1].toLowerCase());
const norm = (t: string[]) => [...new Set(t.map((x) => x.replace(/^#/, "").toLowerCase()).filter(Boolean))];
const verdict = (v: unknown): Note["verdict"] => (v === "fix" || v === "ok" || v === "question" ? v : bad("verdict must be fix, ok or question"));
function box(v: any, m: { w: number; h: number }): Note["box"] {
  if (v === null || v === undefined) return undefined;
  const x = Math.max(0, int(v.x, "box.x")), y = Math.max(0, int(v.y, "box.y")), w = Math.min(m.w - x, int(v.w, "box.w")), h = Math.min(m.h - y, int(v.h, "box.h"));
  return w < 1 || h < 1 ? bad("the box is outside the picture") : { x, y, w, h };
}
function range(b: any, cur: Pick<Note, "f0" | "f1" | "frame"> | null, frames: number) {
  const frame = b.frame !== undefined ? int(b.frame, "frame") : cur?.frame ?? int(b.f0, "frame"), f0 = b.f0 !== undefined ? int(b.f0, "f0") : cur?.f0 ?? frame, f1 = b.f1 !== undefined ? int(b.f1, "f1") : cur && b.f0 === undefined ? cur.f1 : f0 + 1;
  if (frame < 0 || frame >= frames || f0 < 0 || f0 >= frames) bad(`the note is outside the video (0 to ${frames - 1})`);
  if (f1 < f0) bad("f1 is before f0");
  return { frame, f0, f1: Math.max(f0 + 1, Math.min(frames, f1)) }; // f1 is exclusive
}
export function createNote(videoId: string, b: any): Note {
  const raw = rawManifest(videoId), v = getVersion(videoId, b.version), text = str(b.text ?? "", "text"), vd = verdict(b.verdict ?? "fix");
  const tags = norm([...(b.tags ? strings(b.tags, "tags") : []), ...tagsIn(text)]), at = now(), bx = box(b.box, raw); if (!text && vd !== "ok" && !tags.length && !bx) bad("the note is empty");
  const clientId = typeof b.clientId === "string" ? b.clientId.slice(0, 100) : undefined, again = clientId && db.noteByClient(videoId, clientId); if (again) return again; // the browser sends a note again when it did not get the answer
  const n = db.insertNote({ id: newId("n"), videoId, version: v.id, ...range(b, null, v.frames), targets: b.targets ? strings(b.targets, "targets") : [], text, tags, verdict: vd, box: bx, status: tags.includes("idea") || b.status === "parked" ? "parked" : b.status === "closed" ? "closed" : "draft", replies: [], createdAt: at, updatedAt: at }, clientId);
  emit("notes", videoId, n); return n;
}
const idle = (n: Note) => { if (n.status === "queued" || n.status === "working") throw new HttpError(409, "this note is in a running job. Stop the job first"); };
export function patchNote(id: string, b: any): Note {
  const n = db.getNote(id), p: Partial<Note> = {}, raw = rawManifest(n.videoId), keys = Object.keys(b).filter((k) => !["text", "tags", "verdict", "status", "targets", "box", "f0", "f1", "frame"].includes(k));
  if (keys.length) bad(`these fields cannot be changed: ${keys.join(", ")}`); idle(n);
  if (b.text !== undefined) { p.text = str(b.text, "text"); }
  if (b.tags !== undefined || b.text !== undefined) { const old = new Set(tagsIn(n.text)); p.tags = norm([...(b.tags !== undefined ? strings(b.tags, "tags") : n.tags.filter((t) => !old.has(t))), ...tagsIn(p.text ?? n.text)]); }
  if (b.verdict !== undefined) p.verdict = verdict(b.verdict);
  if (b.targets !== undefined) p.targets = strings(b.targets, "targets");
  if ("box" in b) p.box = box(b.box, raw);
  const after = { ...n, ...p }; if (!after.text && after.verdict !== "ok" && !after.tags.length && !after.box) bad("the note is empty");
  const moved = ["f0", "f1", "frame"].some((k) => b[k] !== undefined); if (moved) Object.assign(p, range(b, n, getVersion(n.videoId, n.version).frames));
  if (b.status !== undefined) { if (!["draft", "parked", "closed", "ready", "accepted", "rejected", "failed"].includes(b.status)) bad("queued and working are set by a job only"); p.status = b.status; }
  else if (p.tags) { if (p.tags.includes("idea") && !n.tags.includes("idea")) p.status = "parked"; else if (n.status === "parked" && n.tags.includes("idea") && !p.tags.includes("idea")) p.status = "draft"; }
  const r = db.updateNote(id, p, moved); emit("notes", n.videoId, r); return r;
}
export function removeNote(id: string): Note { const n = db.getNote(id); idle(n); db.deleteNote(id); emit("notes", n.videoId, { id, deleted: true }); return n; }
export function reply(id: string, b: any): Note {
  const n = db.getNote(id), text = str(b.text, "text"); if (!text) bad("the reply is empty");
  let r = db.addReply(id, "owner", text); if (["rejected", "failed", "accepted", "closed"].includes(n.status)) r = db.updateNote(id, { status: "draft" }); // an answer from the owner opens the note again for the next job
  emit("notes", n.videoId, r); return r;
}
export const noteFrame = (n: Note) => frameJpg(n.videoId, n.version, n.frame, n.box);

// ---- notes.md
const clock = (f: number, fps: number) => { const s = f / fps; return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`; };
const show = (v: Val<any>) => (v.v === null || v.how === "missing" ? "not recorded" : `${typeof v.v === "string" ? v.v : JSON.stringify(v.v)}${v.how === "ai" ? " (found by AI, check it)" : ""}${v.src ? `  [${v.src.path}${v.src.line ? `:${v.src.line}` : ""}]` : ""}`).replace(/\s*\n\s*/g, " / ");
const quote = (t: string) => t.split("\n").map((l) => `> ${l}`).join("\n");
function part(c: Component, m: VideoManifest): string[] {
  const o = [`- \`${c.id}\` ${c.label} (${c.kind}, frames ${c.f0} to ${c.f1 - 1}, ${clock(c.f0, m.fps)} to ${clock(c.f1, m.fps)})`]; if (c.text) o.push(`  - text: ${JSON.stringify(c.text)}`);
  for (const f of c.files) o.push(`  - ${f.role}: ${f.path}${f.line ? `:${f.line}${f.endLine && f.endLine !== f.line ? `-${f.endLine}` : ""}` : ""}`);
  if (!c.files.length) o.push("  - source file: not recorded");
  for (const [k, v] of Object.entries(c.props)) o.push(`  - ${k} = ${show(v)}`); return o;
}
export async function notesMd(videoId: string, ids?: string[]): Promise<string> {
  const mine = db.listNotes(videoId), pick = ids ? ids.map((i) => mine.find((n) => n.id === i) ?? bad(`no note ${i} on this video`)) : mine.filter(isOpen);
  const raw = rawManifest(videoId), o = [`# Notes on ${raw.title} (video \`${videoId}\`)`, "", `${pick.length} note${pick.length === 1 ? "" : "s"}. ${raw.fps} fps, ${raw.w}x${raw.h}. Frames count from 0. Change only what each note asks for.`];
  const rules = db.listRules().filter((r) => r.enabled), locks = db.listLocks(videoId);
  if (rules.length) o.push("", "## Rules for all videos", ...rules.map((r) => `- ${r.text.replace(/\n/g, " ")}`));
  if (locks.length) o.push("", "## Locked: do not change", ...locks.map((l) => `- ${l.kind}, frames ${l.f0} to ${l.f1 - 1} (${clock(l.f0, raw.fps)} to ${clock(l.f1, raw.fps)})${l.target ? `, \`${l.target}\`` : ""}`));
  for (const [i, n] of pick.entries()) {
    const m = await getManifest(videoId, n.version), v = getVersion(videoId, n.version), img = await noteFrame(n).catch((e) => `not available (${e.message})`), range = n.f1 - n.f0 > 1;
    o.push("", `## ${i + 1}. ${clock(n.frame, m.fps)}, frame ${n.frame}${range ? ` (range: frames ${n.f0} to ${n.f1 - 1})` : ""}`, "", quote(n.text || "OK as it is"), "", `- note id: ${n.id}, ${n.verdict}${n.tags.length ? `, ${n.tags.map((t) => `#${t}`).join(" ")}` : ""}, status ${n.status}`, `- version: ${v.id} (${v.label}), ${v.file}`, `- frame image: ${img}`);
    if (n.box) o.push(`- box on the frame (video pixels): x ${n.box.x}, y ${n.box.y}, width ${n.box.w}, height ${n.box.h}. It is drawn in yellow on the image`);
    for (const r of n.replies) o.push(`- reply from ${r.by === "owner" ? "the owner" : "the AI"}: ${r.text.replace(/\n/g, " / ")}`);
    const hit = n.targets.map((t) => m.components.find((c) => c.id === t) ?? t);
    if (hit.length) { o.push("", "Target:"); for (const c of hit) o.push(...(typeof c === "string" ? [`- \`${c}\` (not in version ${n.version})`] : part(c, m))); }
    else { const near = m.components.filter((c) => c.f0 <= n.frame && n.frame < c.f1); o.push("", "The owner did not choose a part. These parts are active at this frame:"); for (const c of near) o.push(...part(c, m)); if (!near.length) o.push("- none recorded"); }
    for (const w of m.warnings.filter((w) => w.startsWith("The parts and the script shown"))) o.push("", `Warning: ${w}`);
  }
  return o.join("\n") + "\n";
}
