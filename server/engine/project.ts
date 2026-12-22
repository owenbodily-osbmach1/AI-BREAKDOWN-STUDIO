/** Reads a project folder: studio.json (how to build it) and out/timeline.json (what is in the result). The contract is docs/PROJECT-CONTRACT.md. */
import fs from "node:fs";
import path from "node:path";
import type { Component, ControlId, Kind, RecipeRow, ScriptLine, TrackId, Val, VideoManifest } from "../../shared/types.ts";
import { DATA, safeId } from "../util.ts";

export interface ProjectFile {
  schema: 1; id: string; title: string; visibility: "public" | "private"; editable: boolean; fonts: string[];
  commands: { build: string[]; plan?: string[]; stills?: string[]; takes?: string[] };
  output: { video: string; timeline: string };
  link: string[]; ignore: string[]; slow: string[]; estimateS: number;
  compare: { picture: number; sound: number }; sandbox: { network: boolean; env: string[] };
}
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
/** A path inside the folder: not absolute, no "..". */
export const inside = (p: string) => !!p && !path.isAbsolute(p) && !p.split(/[\\/]/).includes("..");
export function readProject(dir: string): ProjectFile {
  const f = path.join(dir, "studio.json"), bad = (m: string): never => { throw new Error(`studio.json: ${m}`); };
  if (!fs.existsSync(f)) throw new Error(`There is no studio.json in ${dir}. See docs/PROJECT-CONTRACT.md.`);
  let j: any; try { j = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return bad(`not valid JSON: ${(e as Error).message}`); }
  if (j.schema !== 1) bad('"schema" must be 1'); if (typeof j.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,60}$/.test(j.id)) bad('"id" must be lower case letters, digits and "-"');
  if (j.visibility !== undefined && j.visibility !== "public" && j.visibility !== "private") bad('"visibility" must be public or private');
  for (const k of ["build", "plan", "stills", "takes"]) if (j.commands?.[k] !== undefined && (!strings(j.commands[k]) || !j.commands[k].length)) bad(`"commands.${k}" must be a list of words, for example ["bun", "src/build.ts"]`);
  if (!j.commands?.build) bad('"commands.build" is missing');
  const list = (k: string) => { const v = j[k] ?? []; if (!strings(v)) bad(`"${k}" must be a list of names`); return v as string[]; };
  for (const p of [...list("link"), j.output?.video ?? "out/final.mp4", j.output?.timeline ?? "out/timeline.json"]) if (!inside(p)) bad(`"${p}" must be a path inside the project`);
  const env = j.sandbox?.env ?? []; if (!strings(env) || env.some((e: string) => !/^[A-Za-z_]\w*$/.test(e))) bad('"sandbox.env" must be a list of variable NAMES, never values');
  return { schema: 1, id: j.id, title: String(j.title ?? j.id), visibility: j.visibility ?? "private", editable: j.editable !== false, fonts: list("fonts"), commands: j.commands,
    output: { video: j.output?.video ?? "out/final.mp4", timeline: j.output?.timeline ?? "out/timeline.json" }, link: list("link"), ignore: list("ignore"), slow: list("slow"), estimateS: Number(j.estimateS) || 0,
    compare: { picture: Number(j.compare?.picture) || 12, sound: Number(j.compare?.sound) || 0.01 }, sandbox: { network: j.sandbox?.network === true, env } };
}

export const videoDir = (id: string) => path.join(DATA(), "videos", safeId(id, "video"));
export const treeDir = (id: string, v: string) => path.join(videoDir(id), "tree", safeId(v, "version"));
export const fileOf = (id: string, v: string) => path.join(videoDir(id), "files", `${safeId(v, "version")}.mp4`);

/** The timeline of one build, with every field filled in and every path absolute (under `root`). */
export interface Timeline { fps: number; w: number; h: number; frames: number; script: ScriptLine[]; components: Component[]; recipe: RecipeRow[]; facts: VideoManifest["facts"]; frameHashes?: string[]; soundHashes?: string[] }
const TRACK: Record<Kind, TrackId> = { shot: "picture", model: "3d", graphic: "text", caption: "captions", voice: "voice", music: "music", sfx: "sfx" };
const CONTROLS: Record<Kind, ControlId[]> = { shot: [], model: [], graphic: ["text", "graphicStyle"], caption: ["text", "captionStyle"], voice: ["take", "line", "gap"], music: ["music"], sfx: [] };
const ALL: ControlId[] = ["text", "captionStyle", "graphicStyle", "music", "gap", "take", "line", "grade"];
const val = (v: any, abs: (p: string) => string): Val<any> => (v && typeof v === "object" && "how" in v ? { ...v, ...(v.src?.path ? { src: { ...v.src, path: abs(v.src.path) } } : {}) } : v === null || v === undefined ? { v: null, how: "missing" } : { v, how: "file" });

export function readTimeline(file: string, root: string): Timeline {
  const bad = (m: string): never => { throw new Error(`${path.basename(file)}: ${m}`); };
  if (!fs.existsSync(file)) throw new Error(`The build did not write ${path.basename(file)}. See docs/PROJECT-CONTRACT.md.`);
  let j: any; try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return bad(`not valid JSON: ${(e as Error).message}`); }
  for (const k of ["fps", "w", "h", "frames"]) if (!Number.isFinite(j[k]) || j[k] <= 0) bad(`"${k}" must be a number above 0`);
  if (!Number.isInteger(j.frames)) bad('"frames" must be a whole number');
  const abs = (p: string) => (path.isAbsolute(p) ? p : path.join(root, p)), at = (x: any, what: string) => { if (!Number.isInteger(x.f0) || !Number.isInteger(x.f1) || x.f0 < 0 || x.f1 <= x.f0) bad(`${what}: f0 and f1 must be whole frames with f1 after f0`); };
  const seen = new Set<string>();
  const components = (j.components ?? []).map((c: any, i: number): Component => {
    const what = `components[${i}]${c?.id ? ` (${c.id})` : ""}`; if (typeof c?.id !== "string" || !c.id) bad(`${what}: "id" is missing`); if (seen.has(c.id)) bad(`${what}: this id is used twice`); seen.add(c.id);
    if (!(c.kind in TRACK)) bad(`${what}: "kind" must be one of ${Object.keys(TRACK).join(", ")}`); at(c, what);
    const kind = c.kind as Kind; const controls = (c.controls ?? CONTROLS[kind]).filter((x: ControlId) => ALL.includes(x));
    return { id: c.id, kind, track: c.track ?? TRACK[kind], label: String(c.label ?? c.text ?? c.id), f0: c.f0, f1: Math.min(c.f1, Math.max(j.frames, c.f0 + 1)), ...(c.text !== undefined ? { text: String(c.text) } : {}), ...(c.line !== undefined ? { line: Number(c.line) } : {}),
      props: Object.fromEntries(Object.entries(c.props ?? {}).map(([k, v]) => [k, val(v, abs)])), files: (c.files ?? []).map((f: any) => (typeof f === "string" ? { path: abs(f), role: "code" } : { role: "code", ...f, path: abs(f.path) })), stepIds: strings(c.stepIds) ? c.stepIds : [], controls };
  });
  const script = (j.script ?? []).map((l: any, i: number): ScriptLine => {
    const what = `script[${i}]`; if (!Number.isInteger(l?.n) || typeof l.spoken !== "string") bad(`${what}: "n" and "spoken" are needed`); at(l, what); const wav = l.wav ? abs(l.wav) : "";
    const takes = (l.takes ?? (wav ? [{ id: `line${l.n}`, file: l.wav, chosen: true }] : [])).map((t: any) => ({ ...t, id: String(t.id), file: abs(t.file), chosen: t.chosen === true }));
    return { n: l.n, spoken: l.spoken, ...(l.approved ? { approved: l.approved } : {}), f0: l.f0, f1: l.f1, wav, words: l.words ?? [], takes };
  });
  const hashes = (k: string) => (strings(j[k]) && j[k].length === j.frames ? j[k] : undefined);
  return { fps: j.fps, w: j.w, h: j.h, frames: j.frames, script, components, recipe: (j.recipe ?? []).map((r: any) => ({ key: r.key, label: String(r.label ?? r.key), value: val(r.value, abs), ...(r.controls ? { controls: r.controls } : {}) })), facts: j.facts ?? [], frameHashes: hashes("frameHashes"), soundHashes: hashes("soundHashes") };
}
