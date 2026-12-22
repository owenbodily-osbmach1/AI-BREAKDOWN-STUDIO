// Builds prompts from the readable files in templates/. A part is left out when one of its values is missing.
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { AiStepFull, Component, Lock, Note, Rule, Val, VideoManifest } from "../../shared/types.ts";
import { PROJECT } from "../util.ts";
import { musicFiles } from "./overrides.ts";
import type { FileGiven } from "./types.ts";

export interface Built { text: string; parts: string[]; files: FileGiven[]; images: string[] }
export type Values = Record<string, string | number | null | undefined>;
const tpl = (name: string) => readFileSync(join(import.meta.dir, "templates", `${name}.md`), "utf8");
export const systemText = () => tpl("system").trim();

/** Only the parts in `only` (when given), in file order. Values are put in once: text from a value is never read as a template. */
export function render(name: string, v: Values, only?: string[]): { text: string; parts: string[] } {
  const parts: string[] = [], out: string[] = [];
  for (const block of tpl(name).split(/^@part /m).slice(1)) {
    const nl = block.indexOf("\n"), key = block.slice(0, nl).trim(), body = block.slice(nl + 1).trim(); if (only && !only.includes(key)) continue;
    const need = [...body.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]); if (need.some((k) => v[k] === undefined || v[k] === null || v[k] === "")) continue;
    parts.push(key); out.push(body.replace(/\{\{(\w+)\}\}/g, (_, k) => String(v[k])));
  }
  return { text: `${out.join("\n\n")}\n`, parts };
}
/** Text from outside, for example web pages. The end mark cannot be faked from inside. */
export function asData(text: string, source: string) { return `<data source="${source.replace(/["<>\n]/g, " ").slice(0, 200)}">\n${text.replace(/<(\/?)\s*data\b/gi, "&lt;$1data")}\n</data>`; }

export const sec = (f: number, fps: number) => { const s = f / fps; return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`; };
const span = (a: number, b: number, fps: number) => b - a <= 1 ? `${sec(a, fps)} (frame ${a})` : `${sec(a, fps)} to ${sec(b, fps)} (frames ${a} to ${b - 1})`;
const HOW: Record<Val["how"], string> = { file: "from file", ai: "found by AI, can be wrong", logged: "from a log", missing: "not recorded" };
export const showVal = (v: Val<any>) => v.how === "missing" || v.v === null ? "not recorded" : `${typeof v.v === "string" ? v.v : JSON.stringify(v.v)} (${HOW[v.how]})`;

/** Targets that the owner clicked, or else what is on screen or spoken at that time. */
export function targetsOf(m: VideoManifest, n: Pick<Note, "targets" | "f0" | "f1">): { list: Component[]; guessed: boolean } {
  const picked = m.components.filter((c) => n.targets.includes(c.id)); if (picked.length) return { list: picked, guessed: false };
  return { list: m.components.filter((c) => c.f0 < n.f1 && n.f0 < c.f1 && c.track !== "music").slice(0, 8), guessed: true };
}
/** A path in the manifest (relative to the project folder, or absolute) to the same file in the workspace. */
export function inWorkspace(path: string, videoId: string, dir: string): string | null {
  const kept = path.replace(/^.*\/videos\/[^/]+\/tree\/v\d+\//, ""), cut = kept.split(`/${videoId}/`), c = [cut.length > 1 ? cut.slice(1).join(`/${videoId}/`) : kept, kept].filter((p) => !p.startsWith("/") && !p.split("/").includes(".."));
  return c.find((p) => existsSync(join(dir, p))) ?? null;
}

/** The manifest counts lines in the original file. The private copy has a few changed lines, so find the same text there. */
function lineIn(orig: string, line: number | undefined, dir: string, f: string): { line?: number; sure: boolean } {
  if (!line || !existsSync(join(dir, f))) return { line, sure: false }; const src = orig.startsWith("/") ? orig : join(PROJECT, orig), now = readFileSync(join(dir, f), "utf8").split("\n"); if (!existsSync(src)) return { line, sure: false };
  const want = readFileSync(src, "utf8").split("\n")[line - 1]?.trim(); if (!want) return { line, sure: false }; const at = now.flatMap((l, i) => l.trim() === want ? [i + 1] : []).sort((a, b) => Math.abs(a - line) - Math.abs(b - line));
  return at.length ? { line: at[0], sure: true } : { line, sure: false };
}

const list = (xs: string[]) => xs.length ? xs.map((x) => `- ${x}`).join("\n") : null;
export function commonValues(m: VideoManifest, n: Pick<Note, "targets" | "f0" | "f1" | "frame">, rules: Rule[]) {
  const { list: ts, guessed } = targetsOf(m, n);
  const near = m.script.filter((l) => l.f0 < n.f1 && n.f0 < l.f1 || ts.some((t) => t.line === l.n)).map((l) => l.n);
  const prev = near.length ? Math.min(...near) : (m.script.filter((l) => l.f1 <= n.f0).at(-1)?.n ?? 0) + 1, next = near.length ? Math.max(...near) : prev - 1;
  const around = m.script.filter((l) => l.n >= prev - 1 && l.n <= next + 1);
  return { ts, guessed, values: {
    title: m.title, fonts: (m.fonts ?? []).map((f) => JSON.stringify(f)).join(" | ") || "string", w: m.w, h: m.h, fps: m.fps, lengthS: (m.frames / m.fps).toFixed(1),
    target: ts.length ? `${guessed ? "The owner did not pick a part. These are on at that time:\n" : ""}${list(ts.map((c) => `${c.id}: ${c.label}, ${c.kind}, ${span(c.f0, c.f1, m.fps)}${c.text ? `, text "${c.text}"` : ""}`))}` : null,
    values: list(ts.flatMap((c) => Object.entries(c.props).map(([k, v]) => `${c.id} ${k}: ${showVal(v)}`)).slice(0, 80)),
    neighbours: list(around.map((l) => `Line ${l.n}${near.includes(l.n) ? " (this one)" : ""}, ${span(l.f0, l.f1, m.fps)}: "${l.spoken}"`)),
    rules: list(rules.filter((r) => r.enabled).map((r) => r.text)),
  } };
}

export const ANSWER = {
  agent: `{"kind": "overrides", "patch": {...}, "reply": "..."}   settings alone do it, no file was edited
{"kind": "code", "reply": "..."}                        you edited files
{"kind": "retake", "line": 9, "reply": "..."}          same words, spoken again
{"kind": "question", "question": "..."}                you need one answer from the owner first`,
  json: `{"kind": "overrides", "patch": {...}, "reply": "..."}   settings alone do it
{"kind": "code", "edits": [{"file": "src/render.ts", "old": "...", "new": "..."}], "reply": "..."}
{"kind": "files", "files": ["src/other.ts"]}           you must see another file first (once)
{"kind": "retake", "line": 9, "reply": "..."}          same words, spoken again
{"kind": "question", "question": "..."}                you need one answer from the owner first`,
};

export interface NoteInput {
  m: VideoManifest; note: Note; rules: Rule[]; locks: Lock[]; dir: string; frame: string | null; mode: "agent" | "json";
  moreFiles?: string[]; examples?: string | null; retry?: string; without?: string[];
  rejected?: Rejection[];                                         // earlier jobs on this note that the owner rejected, oldest first
}
/** One earlier try on a note that the owner rejected. `reason` is their text, unchanged. */
export interface Rejection { when: string; version: string; tried: string; changes: string[]; reason?: string }
export function rejectedText(rs: Rejection[] | undefined): string | null {
  if (!rs?.length) return null;
  return rs.map((r, k) => [`${k + 1}. Try of ${r.when.slice(0, 16).replace("T", " ")} on version ${r.version}.`, `What was tried: ${r.tried}`, ...(r.changes.length ? [`What changed in the video: ${r.changes.join("; ")}`] : []),
    r.reason ? `The owner rejected it. Their reason:\n${asData(r.reason, "owner")}` : "The owner rejected it and gave no reason."].join("\n")).join("\n\n");
}
export function notePrompt(i: NoteInput): Built {
  const { m, note: n } = i, { ts, values } = commonValues(m, n, i.rules), files: FileGiven[] = [];
  const src = ts.flatMap((c) => c.files.filter((f) => f.role !== "media").map((f) => { const at = inWorkspace(f.path, m.id, i.dir), l = at ? lineIn(f.path, f.line, i.dir, at) : { line: f.line, sure: false }; return { id: c.id, path: f.path, at, sure: l.sure, line: l.line, endLine: f.endLine && f.line && l.line ? l.line + f.endLine - f.line : undefined }; }));
  const codeFiles = [...new Set([...src.map((s) => s.at).filter((x): x is string => !!x), ...(i.moreFiles ?? [])])];
  const source = list([...src.map((s) => s.at ? `${s.id}: ${s.at}${s.line ? `, ${s.sure ? "" : "near "}line ${s.line}${s.endLine && s.endLine > s.line ? ` to ${s.endLine}` : ""}` : ""}` : `${s.id}: ${basename(s.path)} (not in your folder)`)].filter((x, k, a) => a.indexOf(x) === k));
  let body = "", left = 400_000; // characters of file text for models without file tools
  if (i.mode === "json") for (const f of codeFiles) {
    const p = join(i.dir, f); if (!existsSync(p) || statSync(p).size > left) continue; const t = readFileSync(p, "utf8"); left -= t.length;
    files.push({ path: f, why: i.moreFiles?.includes(f) ? "the model asked for it" : "code of the target" }); body += `### File ${f}\n<data source="${f}">\n${t}\n</data>\n\n`;
  } else for (const f of codeFiles) files.push({ path: f, why: "named in the prompt; see files read" });
  const b = n.box, ids = (k: string) => m.components.filter((c) => c.kind === k).map((c) => c.id).join(", ") || "none";
  const v: Values = { ...values, time: span(n.f0, n.f1, m.fps), tags: n.tags.join(" ") || "none", note: n.text.trim(),
    thread: list(n.replies.map((r) => `${r.by === "owner" ? "the owner" : "AI"}: ${r.text}`)), rejected: rejectedText(i.rejected),
    frameTime: i.frame ? span(n.frame, n.frame + 1, m.fps) : null, box: b ? `The owner drew a box on it: left ${Math.round(b.x)}, top ${Math.round(b.y)}, ${Math.round(b.w)} wide, ${Math.round(b.h)} high, in video pixels.` : "The owner drew no box.",
    source: source ?? "Not recorded. Search the folder for it.",
    locks: list(i.locks.map((l) => `${l.kind === "picture" ? "Picture" : "Sound"} ${span(l.f0, l.f1, m.fps)}${l.target ? ` (${l.target})` : ""}`)),
    examples: i.examples, retry: i.retry, files: body || (i.mode === "json" ? "(No code file is known for this part. Ask for the file you need.)" : null), answer: ANSWER[i.mode],
    ids: `captions ${ids("caption")}; graphics ${ids("graphic")}; lines ${m.script.map((l) => `${l.n}${l.takes.length ? ` (takes ${l.takes.map((t) => t.id).join(", ")})` : ""}`).join(", ")}; music files ${musicFiles(m).join(", ") || "none"}` };
  const drop = new Set([...(i.without ?? []), i.mode === "agent" ? "codeJson" : "codeAgent"]);
  const all = ["task", "note", "thread", "rejected", "frame", "target", "values", "neighbours", "source", "rules", "locks", "examples", "keep", "overrides", "codeAgent", "codeJson", "answer", "retry"];
  const r = render("note", v, all.filter((p) => !drop.has(p)));
  return { ...r, files, images: i.frame && r.parts.includes("frame") ? [i.frame] : [] };
}

export interface RewriteInput { m: VideoManifest; n: number; rules: Rule[]; frame?: string | null; examples?: string | null; parts?: string[] }
export function rewritePrompt(i: RewriteInput): Built {
  const l = i.m.script.find((x) => x.n === i.n); if (!l) throw new Error(`There is no line ${i.n} in this video.`);
  const at = { targets: i.m.components.filter((c) => c.kind === "voice" && c.line === l.n).map((c) => c.id), f0: l.f0, f1: l.f1, frame: l.f0 };
  const words = l.spoken.split(/\s+/).length, { values } = commonValues(i.m, at, i.rules);
  const r = render("rewrite", { ...values, n: l.n, line: l.spoken, time: span(l.f0, l.f1, i.m.fps), words, maxWords: words + 2, frameTime: i.frame ? span(l.f0, l.f0 + 1, i.m.fps) : null, examples: i.examples }, i.parts);
  return { ...r, files: [], images: i.frame && r.parts.includes("frame") ? [i.frame] : [] };
}

/** The fixed list of what a fuller prompt adds. Nothing else may differ. */
export const FULLER = ["frame", "values", "neighbours", "rules", "examples"] as const;
export const FULLER_LABEL: Record<(typeof FULLER)[number], string> = { frame: "the video frame", values: "the current values", neighbours: "the lines before and after", rules: "the owner's rules", examples: "two accepted examples" };

/** Two changes that the owner accepted, taken from stored steps. */
export function exampleText(steps: AiStepFull[], notes: Pick<Note, "id" | "text" | "status">[]): string | null {
  const ok = notes.filter((n) => n.status === "accepted").reverse(), out: string[] = [];
  for (const n of ok) {
    const s = steps.filter((x) => x.params.noteId === n.id && x.status === "ok" && x.params.result).at(-1); if (!s || out.length === 2) continue;
    out.push(`Note: "${n.text}"\nChange: ${JSON.stringify(s.params.result).slice(0, 1500)}`);
  }
  return out.length ? out.join("\n\n") : null;
}

/** Line diff between two prompts, for the screen: "+" was added, "-" was removed, " " is the same. */
export function promptDiff(a: string, b: string): { op: "+" | "-" | " "; text: string }[] {
  const x = a.split("\n"), y = b.split("\n"), w = y.length + 1, t = new Uint32Array((x.length + 1) * w), out: { op: "+" | "-" | " "; text: string }[] = [];
  if (x.length * y.length > 4e6) return [{ op: "-", text: a }, { op: "+", text: b }];
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  for (let i = 0, j = 0; i < x.length || j < y.length;) {
    if (i < x.length && j < y.length && x[i] === y[j]) { out.push({ op: " ", text: x[i] }); i++; j++; }
    else if (j >= y.length || i < x.length && t[(i + 1) * w + j] >= t[i * w + j + 1]) out.push({ op: "-", text: x[i++] }); else out.push({ op: "+", text: y[j++] });
  }
  return out;
}
