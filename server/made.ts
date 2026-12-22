// The "What was made" board (GET /api/videos/:id/made): the real things a video is built from and how they go together.
// Two inputs: the manifest (parts, shots, tracks, steps) and a hand-curated recipe, $DATA/made/<id>.json (sources, programs,
// models, settings, where to change them). A video without a recipe gets a smaller board from the manifest alone.
// Pictures and copied sounds live in $DATA/cache/made/<id>/ (your own script fills it, see docs/PROJECT-CONTRACT.md); GET /api/videos/:id/made/file/:name serves them.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChangeHere, Knob, MadeBoard, MadeEdge, MadeEdgeKind, MadeItem, MadeKind, MadeLayer, MadeNode, MadeShow, MadeWork, PromptCard, RunsOn } from "../shared/made.ts";
import * as actions from "./actions.ts";
import type { AiStep, Component, StepPlain, TrackId, VideoManifest } from "../shared/types.ts";
import { whereOf } from "../shared/aiview.ts";
import { plainOf } from "./aiview.ts";
import * as man from "./manifest.ts";
import { DATA, HttpError, PROJECT, overlaps, realpathOrNull, safeId, stepRefs } from "./util.ts";

// ---- the recipe file
type Where = { path: string; line?: number; find?: string };
export interface RecipeNode {
  id: string; layer: "source" | "process" | "asset"; kind: MadeKind; title: string; sub?: string; what: string; how?: string;
  runs?: RunsOn; knobs?: (Knob & { find?: string })[]; change?: (ChangeHere & { find?: string })[]; rerun?: string;
  files?: { path: string; line?: number; role: "code" | "media" | "data" }[]; stepIds?: string[];
  ranges?: [number, number][];  // frames where an extra asset is seen (for "in" lines to shots)
  audioPath?: string;           // a real sound file that the file route already serves
  copyAudio?: string;           // a sound outside the video: copy it into the cache folder under this node's name
  picture?: Picture;            // what its small picture should show, for a script that draws them
  work?: RecipeWork;            // work in progress: its STATUS file, folder and action log are read on each board load
  show?: RecipeShow;            // a test result: pictures and .glb models, checked on each board load
  opens?: "actions";            // a button in the side panel opens this Board view
}
/** `log` is the ACTIONS.jsonl whose file route serves the files (they must be in its folder or named in it). Paths as in `files`. */
export interface RecipeShow { log: string; caption?: string; pictures: string[]; models?: { path: string; title: string; note?: string; clean?: string; cleanNote?: string }[] }
/** Paths inside the project folder. `log` is the ACTIONS.jsonl; `status` and `folder` may not exist yet. */
export interface RecipeWork { log: string; phase: string; status: string; folder: string }
export type Picture =
  | { type: "image"; path: string } | { type: "dem"; path: string; meta: string } | { type: "text"; path: string } | { type: "font"; path: string }
  | { type: "geo"; layers: { path: string; fill?: string; stroke?: string; width?: number }[] };
/** Settings for the parts that come from the manifest. Key: a component id ("model:robot") or a group ("@voice", "@music", "@sfx", "@captions", "@text"). */
export interface RecipeAsset {
  kind?: "model3d" | "mapLayer"; by?: string[]; what?: string; how?: string; knobs?: (Knob & { find?: string })[]; change?: (ChangeHere & { find?: string })[];
  iso?: string; isoFrame?: number; // for a script that draws pictures of 3D parts: object names to keep, and the frame to render
}
export interface Recipe { schema: 1; videoId: string; nodes: RecipeNode[]; edges: { source: string; target: string; kind: MadeEdgeKind; label?: string }[]; assets: Record<string, RecipeAsset>; gaps: string[] }

/** "~/x" is in the home folder, "/x" is absolute, anything else is inside the project folder. */
export const resolvePath = (p: string) => (p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : path.resolve(PROJECT, p));
export const cacheDir = (id: string) => path.join(DATA(), "cache", "made", safeId(id, "video"));
/** The cache file name of a node or item: "shot:robot" → "shot-robot.jpg". */
export const fileName = (id: string, ext = "jpg") => `${id.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+/, "")}.${ext}`;
/** The cache name of a sound effect: the library file name with "sfx-" in front. */
export const sfxName = (file: string) => fileName(`sfx-${path.basename(file).replace(/\.[^.]+$/, "")}`, path.extname(file).slice(1).toLowerCase() || "wav");

export function loadRecipe(id: string): { recipe: Recipe | null; gaps: string[] } {
  const f = path.join(DATA(), "made", `${safeId(id, "video")}.json`); if (!fs.existsSync(f)) return { recipe: null, gaps: [] };
  try {
    const r = JSON.parse(fs.readFileSync(f, "utf8")) as Recipe;
    if (r.schema !== 1 || !Array.isArray(r.nodes) || !Array.isArray(r.edges)) throw new Error("it is not a schema 1 recipe");
    return { recipe: { ...r, assets: r.assets ?? {}, gaps: r.gaps ?? [] }, gaps: [] };
  } catch (e: any) { return { recipe: null, gaps: [`The recipe file made/${id}.json could not be read (${String(e?.message ?? e).slice(0, 200)}). The board below is from the manifest only.`] }; }
}

// ---- the board
export interface BoardEnv {
  thumb: (name: string) => string | undefined;   // URL of a cache file, when it exists
  fileUrl: (abs: string) => string | undefined;  // URL of a real file of the video, when it exists
  plain: (stepId: string) => StepPlain | null;
  hidden?: Set<string>;                          // experiments without a pick: their steps are not shown
  work?: (w: RecipeWork) => MadeWork;            // live state of a work node (STATUS file, pictures, action count)
  show?: (s: RecipeShow) => MadeShow;            // the pictures and models of a test node that exist now
}
const TRACKS: TrackId[] = ["picture", "3d", "text", "captions", "voice", "music", "sfx"];
const TRACK: Record<TrackId, { title: string; what: string }> = {
  picture: { title: "Picture", what: "The moving picture under everything: the shots, one after the other." },
  "3d": { title: "3D", what: "The 3D models and map layers, as they show in the picture." },
  text: { title: "Text", what: "Headlines, pills, tags, counters and cards drawn on top of the picture." },
  captions: { title: "Captions", what: "The words of the voice, a few at a time, on screen." },
  voice: { title: "Voice", what: "The spoken lines." },
  music: { title: "Music", what: "The background song." },
  sfx: { title: "Sounds", what: "Short sound effects on the beats." },
};
const ORDER: MadeLayer[] = ["source", "process", "asset", "shot", "track", "final"];
const PROMPT_FILE = /prompt[^/]*\.(txt|md)$/i;

export function boardFrom(m: VideoManifest, recipe: Recipe | null, env: BoardEnv): MadeBoard {
  const nodes = new Map<string, MadeNode>(), edges = new Map<string, MadeEdge>(), gaps: string[] = [];
  const hiddenSteps = new Set(m.steps.filter((s) => s.experimentId && env.hidden?.has(s.experimentId)).map((s) => s.id));
  const steps = m.steps.filter((s) => !hiddenSteps.has(s.id));
  const sec = (f: number) => (f / m.fps).toFixed(1), span = (f0: number, f1: number) => `${sec(f0)}–${sec(f1)} s`;
  const refs = stepRefs(m.id, m.steps), ids = (list: string[]) => refs(list).filter((s) => !hiddenSteps.has(s));
  const clean = <T extends { path?: string; find?: string }>(e: T) => { const { find: _f, ...rest } = e; return (rest.path ? { ...rest, path: resolvePath(rest.path) } : rest) as Omit<T, "find">; };
  const uniq = <T extends { path?: string; line?: number; what?: string; name?: string }>(list: T[]) => list.filter((x, i) => list.findIndex((y) => y.path === x.path && y.line === x.line && (y.what ?? y.name) === (x.what ?? x.name)) === i);
  /** "Change it here": one entry per file and line; the first (the recipe, in plain words) wins over the general one from the manifest. */
  const uniqAt = (list: ChangeHere[]) => list.filter((x, i) => list.findIndex((y) => y.path === x.path && y.line === x.line) === i);
  const add = (n: MadeNode) => { if (nodes.has(n.id)) gaps.push(`Two board nodes have the id ${n.id}; the second one is left out.`); else nodes.set(n.id, n); };
  const edge = (source: string, target: string, kind: MadeEdgeKind, label?: string) => { const id = `${kind}:${source}>${target}`; if (!edges.has(id)) edges.set(id, { id, source, target, kind, ...(label ? { label } : {}) }); };
  const knobsOf = (c: Component): Knob[] => Object.entries(c.props).filter(([, v]) => v && v.v !== null && v.v !== undefined && v.v !== "")
    .map(([k, v]) => ({ name: k, value: typeof v.v === "string" ? v.v : JSON.stringify(v.v), ...(v.src ? { path: v.src.path, ...(v.src.line ? { line: v.src.line } : {}) } : {}) }));
  const changeOf = (c: Component, what: string): ChangeHere[] => c.files.filter((f) => f.role !== "media").map((f) => ({ what, path: f.path, ...(f.line ? { line: f.line } : {}) }));
  const filesOf = (c: Component) => c.files.map((f) => ({ path: f.path, ...(f.line ? { line: f.line } : {}), role: f.role }));
  const R = recipe?.assets ?? {};
  const cur = m.versions.find((v) => v.current) ?? m.versions.at(-1);

  // recipe nodes: sources, programs, extra assets
  const ranges = new Map<string, [number, number][]>();
  for (const r of recipe?.nodes ?? []) {
    if (!["source", "process", "asset"].includes(r.layer)) { gaps.push(`Recipe node ${r.id} has the layer ${r.layer}; only source, process and asset are allowed.`); continue; }
    if (r.ranges?.length) ranges.set(r.id, r.ranges);
    const w = r.work && env.work ? env.work(r.work) : undefined, sh = r.show && env.show ? env.show(r.show) : undefined, pic = env.thumb(fileName(r.id)) ?? w?.pictures[0]?.url ?? sh?.pictures[0]?.url;
    if (w?.blockers.length) gaps.push(`${r.title}: blocked: ${w.blockers.join("; ")}`);
    add({ id: r.id, layer: r.layer, kind: r.kind, title: r.title, ...(w ? { sub: workSub(w) } : r.sub ? { sub: r.sub } : {}), ...(r.opens ? { opens: r.opens } : {}), what: r.what, ...(r.how ? { how: r.how } : {}),
      ...(pic ? { thumb: pic } : {}), ...(w ? { work: w } : {}), ...(sh ? { show: sh } : {}),
      ...(r.audioPath && env.fileUrl(resolvePath(r.audioPath)) ? { audio: env.fileUrl(resolvePath(r.audioPath)) } : r.copyAudio && env.thumb(fileName(r.id, extOf(r.copyAudio))) ? { audio: env.thumb(fileName(r.id, extOf(r.copyAudio))) } : {}),
      ...(r.ranges?.length ? { f0: Math.min(...r.ranges.map((x) => x[0])), f1: Math.max(...r.ranges.map((x) => x[1])) } : {}),
      componentIds: [], stepIds: ids(r.stepIds ?? []), files: uniq([...(r.files ?? []).map((f) => ({ ...f, path: resolvePath(f.path) })), ...(w?.outputs ?? []).map((o) => ({ path: o, role: roleOf(o) }))]),
      ...(r.runs ? { runs: r.runs } : {}), ...(r.knobs?.length ? { knobs: r.knobs.map(clean) } : {}), change: (r.change ?? []).map(clean), ...(r.rerun ? { rerun: r.rerun } : {}) });
  }

  // parts of the video, from the manifest
  const comps = m.components, by = (key: string, id: string) => { for (const p of R[key]?.by ?? []) edge(p, id, "makes"); };
  const group = (key: string, list: Component[], base: Omit<MadeNode, "componentIds" | "stepIds" | "files" | "change" | "f0" | "f1">, change: ChangeHere[], items?: MadeItem[]) => {
    if (!list.length) return;
    const a = R[key];
    add({ ...base, ...(a?.what ? { what: a.what } : {}), ...(a?.how ? { how: a.how } : recipe ? {} : { how: "Not described yet: this video has no recipe file." }),
      f0: Math.min(...list.map((c) => c.f0)), f1: Math.max(...list.map((c) => c.f1)), componentIds: list.map((c) => c.id), stepIds: ids(list.flatMap((c) => c.stepIds)),
      files: uniq(list.flatMap(filesOf)), ...(a?.knobs?.length || base.knobs?.length ? { knobs: [...(base.knobs ?? []), ...(a?.knobs ?? []).map(clean)] } : {}),
      change: uniqAt([...(a?.change ?? []).map(clean), ...change]), ...(items ? { items } : {}) });
    by(key, base.id); for (const t of new Set(list.map((c) => c.track))) edge(base.id, `track:${t}`, "onto");
  };
  const slug = (c: Component) => c.id.replace(/^[a-z0-9]+:/i, "");

  for (const c of comps.filter((c) => c.kind === "shot")) {
    const id = `shot:${slug(c)}`, a = R[c.id];
    add({ id, layer: "shot", kind: "shot", title: c.label, sub: `${span(c.f0, c.f1)}`, what: a?.what ?? `Shot "${c.label}", on screen from ${span(c.f0, c.f1)}.`, ...(a?.how ? { how: a.how } : {}),
      ...(env.thumb(fileName(id)) ? { thumb: env.thumb(fileName(id)) } : {}), f0: c.f0, f1: c.f1, componentIds: [c.id], stepIds: ids(c.stepIds), files: filesOf(c),
      ...(knobsOf(c).length ? { knobs: knobsOf(c) } : {}), change: uniqAt([...(a?.change ?? []).map(clean), ...changeOf(c, "Change this shot (camera and timing)")]) });
    edge(id, `track:${c.track}`, "onto");
  }
  for (const c of comps.filter((c) => c.kind === "model")) {
    const a = R[c.id], kind = a?.kind ?? "model3d", id = `asset:${kind === "mapLayer" ? "map" : "model"}:${slug(c)}`;
    add({ id, layer: "asset", kind, title: c.label, sub: `on screen ${span(c.f0, c.f1)}`,
      what: a?.what ?? (kind === "mapLayer" ? `${c.label}: a map layer.` : `${c.label}: a 3D model in the video.`),
      ...(a?.how ? { how: a.how } : recipe ? {} : { how: "Not described yet: this video has no recipe file." }),
      ...(env.thumb(fileName(id)) ? { thumb: env.thumb(fileName(id)) } : {}), f0: c.f0, f1: c.f1, componentIds: [c.id], stepIds: ids(c.stepIds), files: filesOf(c),
      ...(knobsOf(c).length || a?.knobs?.length ? { knobs: [...knobsOf(c), ...(a?.knobs ?? []).map(clean)] } : {}), change: uniqAt([...(a?.change ?? []).map(clean), ...changeOf(c, `Change ${c.label}`)]) });
    by(c.id, id); edge(id, `track:${c.track}`, "onto");
  }
  for (const c of comps.filter((c) => c.kind === "voice")) {
    const id = `asset:voice:${slug(c)}`, line = m.script.find((l) => l.n === c.line), text = c.text ?? line?.spoken ?? "", a = R["@voice"];
    const wav = line?.wav ?? c.files.find((f) => f.role === "media")?.path, n = c.line ?? Number(slug(c));
    add({ id, layer: "asset", kind: "voice", title: `Line ${n}`, sub: span(c.f0, c.f1), what: text ? `Spoken line ${n}: "${text}"` : `Spoken line ${n}.`,
      ...(a?.how ? { how: a.how } : recipe ? {} : { how: "Not described yet: this video has no recipe file." }),
      ...(wav && env.fileUrl(wav) ? { audio: env.fileUrl(wav) } : {}), f0: c.f0, f1: c.f1, componentIds: [c.id], stepIds: ids(c.stepIds), files: filesOf(c),
      ...(knobsOf(c).length || a?.knobs?.length ? { knobs: [...knobsOf(c), ...(a?.knobs ?? []).map(clean)] } : {}),
      change: uniqAt([...changeOf(c, `Change what line ${n} says`), ...(a?.change ?? []).map(clean)]) });
    by("@voice", id); edge(id, `track:${c.track}`, "onto");
  }
  const music = comps.filter((c) => c.kind === "music"), mfile = music.flatMap((c) => c.files).find((f) => f.role === "media")?.path;
  group("@music", music, { id: "asset:music", layer: "asset", kind: "music", title: music.length === 1 ? `Music: ${music[0].label}` : `Music (${music.length})`, sub: music.length ? span(Math.min(...music.map((c) => c.f0)), Math.max(...music.map((c) => c.f1))) : undefined,
    what: "The background song as it plays in the video.", ...(mfile && env.fileUrl(mfile) ? { audio: env.fileUrl(mfile) } : {}), ...(music.length === 1 && knobsOf(music[0]).length ? { knobs: knobsOf(music[0]) } : {}) },
    music.flatMap((c) => changeOf(c, "Change the music")));
  const sfx = comps.filter((c) => c.kind === "sfx");
  group("@sfx", sfx, { id: "asset:sfx", layer: "asset", kind: "sfx", title: `Sound effects (${sfx.length})`, sub: `${new Set(sfx.map((c) => c.label)).size} different sounds`, what: "Short sounds on the beats: each one, when it plays." },
    uniq(sfx.flatMap((c) => changeOf(c, "Change this sound effect"))).slice(0, 3),
    sfx.map((c) => { const f = c.files.find((x) => x.role === "media")?.path, au = f ? env.thumb(sfxName(f)) : undefined; return { id: c.id, title: c.label, f0: c.f0, f1: c.f1, componentId: c.id, ...(au ? { audio: au } : {}) }; }));
  const caps = comps.filter((c) => c.kind === "caption");
  group("@captions", caps, { id: "asset:captions", layer: "asset", kind: "captions", title: `Captions (${caps.length} pages)`, sub: "the spoken words on screen", what: "The words of the voice, one to three at a time." },
    uniq(caps.flatMap((c) => changeOf(c, "Change the captions"))).slice(0, 3), caps.map((c) => ({ id: c.id, title: c.text ?? c.label, ...(c.text ? { text: c.text } : {}), f0: c.f0, f1: c.f1, componentId: c.id })));
  const gfx = comps.filter((c) => c.kind === "graphic");
  group("@text", gfx, { id: "asset:text", layer: "asset", kind: "text", title: `On-screen text (${gfx.length})`, sub: "headlines, pills, counters, cards", what: "Everything drawn on top of the picture that is not a caption." },
    [], gfx.map((c) => { const t = env.thumb(fileName(`item-${c.id}`)); return { id: c.id, title: c.label, ...(c.text ? { text: c.text } : {}), f0: c.f0, f1: c.f1, componentId: c.id, ...(t ? { thumb: t } : {}) }; }));
  const known = new Set(["shot", "model", "voice", "music", "sfx", "caption", "graphic"]);
  for (const c of comps.filter((c) => !known.has(c.kind))) gaps.push(`Part ${c.id} has the kind ${c.kind}; the board does not show it.`);

  // tracks and the final video
  for (const t of TRACKS.filter((t) => comps.some((c) => c.track === t))) {
    const list = comps.filter((c) => c.track === t);
    add({ id: `track:${t}`, layer: "track", kind: "track", title: TRACK[t].title, sub: `${list.length} part${list.length === 1 ? "" : "s"}`, what: TRACK[t].what, f0: 0, f1: m.frames, componentIds: list.map((c) => c.id), stepIds: [], files: [], change: [] });
    edge(`track:${t}`, "final", "onto");
  }
  add({ id: "final", layer: "final", kind: "video", title: cur ? `Final video (${cur.id})` : "Final video", sub: `${sec(m.frames)} s · ${m.w} x ${m.h}`, what: "The finished video: every track together.",
    ...(cur ? { thumb: `/api/videos/${encodeURIComponent(m.id)}/media/${encodeURIComponent(cur.id)}/poster.jpg`, files: [{ path: cur.file, role: "media" as const }] } : { files: [] }),
    f0: 0, f1: m.frames, componentIds: [], stepIds: [], change: [] });

  // "in": a 3D model, a map layer or a set of frames is seen in each shot its frames overlap
  const shots = comps.filter((c) => c.kind === "shot");
  for (const n of nodes.values()) {
    if (n.layer !== "asset" || !["model3d", "mapLayer", "frames"].includes(n.kind) || n.f0 === undefined || n.f1 === undefined) continue;
    const rs = ranges.get(n.id) ?? [[n.f0, n.f1]];
    for (const s of shots) if (rs.some(([a, b]) => overlaps(a, b, s.f0, s.f1))) edge(n.id, `shot:${slug(s)}`, "in");
  }
  for (const e of recipe?.edges ?? []) edge(e.source, e.target, e.kind, e.label);
  for (const [k, e] of edges) if (!nodes.has(e.source) || !nodes.has(e.target)) { edges.delete(k); gaps.push(`A line from ${e.source} to ${e.target} was left out: ${nodes.has(e.source) ? e.target : e.source} is not on the board.`); }

  // who made it: a program gets the steps of what it made, and the steps that wrote its code
  const norm = (p: string) => path.resolve(PROJECT, p);
  for (const n of nodes.values()) {
    if (n.layer !== "process") continue;
    const code = new Set(n.files.filter((f) => f.role === "code").map((f) => norm(f.path)));
    const made = [...edges.values()].filter((e) => e.source === n.id && e.kind === "makes").flatMap((e) => nodes.get(e.target)!.layer === "asset" ? nodes.get(e.target)!.stepIds : []);
    const wrote = steps.filter((s) => s.filesWritten.some((f) => code.has(norm(f)))).map((s) => s.id);
    n.stepIds = ids([...n.stepIds, ...wrote, ...made]);
  }

  const prompts: PromptCard[] = steps.filter((s) => s.role !== "voice").map((s: AiStep) => {
    const p = env.plain(s.id), file = s.filesRead.find((f) => PROMPT_FILE.test(path.basename(f)));
    return { stepId: s.id, asked: p?.asked ?? null, by: p?.by ?? null, model: s.model, where: whereOf(s.model), promptChars: s.prompt.chars, ...(file ? { promptFile: file } : {}) };
  });

  if (!recipe) {
    gaps.unshift(`This video has no recipe file (made/${m.id}.json). The board shows only what the manifest knows: its parts, shots, tracks and the final video. Where the data came from and which programs made each part are not described yet.`);
    if (comps.some((c) => c.kind === "model")) gaps.push("Without a recipe, 3D parts are not split into 3D models and map layers: all are shown as 3D models.");
  }
  const noPic = [...nodes.values()].filter((n) => !n.thumb && !n.work && !n.show && (n.layer === "shot" || (n.layer === "asset" && ["model3d", "mapLayer", "frames"].includes(n.kind)) || (recipe?.nodes.find((r) => r.id === n.id)?.picture)));
  if (noPic.length) gaps.push(`${noPic.length} node${noPic.length === 1 ? " has" : "s have"} no picture yet (${noPic.slice(0, 4).map((n) => n.id).join(", ")}${noPic.length > 4 ? ", …" : ""}). Put pictures in the Studio data folder: cache/made/${m.id}/ (docs/PROJECT-CONTRACT.md).`);
  gaps.push(...(recipe?.gaps ?? []));

  const list = [...nodes.values()].sort((a, b) => ORDER.indexOf(a.layer) - ORDER.indexOf(b.layer));
  return { videoId: m.id, nodes: list, edges: [...edges.values()], prompts, gaps };
}
const extOf = (p: string) => path.extname(p).slice(1).toLowerCase() || "wav";

// ---- work in progress (a work box): STATUS/<phase>.json + ACTIONS.jsonl, read on each board load, so a new output shows on the next refresh
const STATE_WORD: Record<string, string> = { done: "Done", running: "Working", blocked: "Blocked", waiting: "Not started" };
const workSub = (w: MadeWork) => [STATE_WORD[w.state] ?? w.state, `${w.actions} AI action${w.actions === 1 ? "" : "s"}`, ...(w.pictures.length ? [`${w.pictures.length} picture${w.pictures.length === 1 ? "" : "s"}`] : [])].join(" · ");
const PICTURE = /\.(jpe?g|png|webp)$/i, MEDIA = /\.(jpe?g|png|webp|mp4|wav|mp3|glb|gltf|obj|ply|stl|fbx|blend)$/i;
const roleOf = (p: string): "media" | "data" | "code" => (MEDIA.test(p) ? "media" : /\.(ts|py|sh|js)$/i.test(p) ? "code" : "data");
/** A real picture file: its first bytes say JPEG, PNG or WebP (a failed download saved as .jpg is left out). */
function isPicture(f: string): boolean {
  if (!PICTURE.test(f)) return false;
  try { const fd = fs.openSync(f, "r"), b = Buffer.alloc(12); try { fs.readSync(fd, b, 0, 12, 0); } finally { fs.closeSync(fd); }
    return (b[0] === 0xff && b[1] === 0xd8) || b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) || (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP"); } catch { return false; }
}
/** The newest pictures in a folder and up to three levels below it (photos, mesh renders). */
function newestPictures(dir: string, max: number): string[] {
  const out: { f: string; t: number }[] = [];
  const look = (d: string, depth: number) => { let ents: fs.Dirent[]; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) { const f = path.join(d, e.name); if (e.isFile() && isPicture(f)) { try { out.push({ f, t: fs.statSync(f).mtimeMs }); } catch { /* gone */ } } else if (e.isDirectory() && depth > 0 && !e.name.startsWith(".")) look(f, depth - 1); } };
  look(dir, 3); return out.sort((a, b) => b.t - a.t).slice(0, max).map((x) => x.f);
}
export function workOf(w: RecipeWork): MadeWork {
  const statusPath = resolvePath(w.status), folder = resolvePath(w.folder), dir = path.dirname(resolvePath(w.log));
  let s: any = null; try { s = JSON.parse(fs.readFileSync(statusPath, "utf8")); } catch { /* not written yet */ }
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const outputs = list(s?.outputs).map((o) => actions.resolveIn(dir, o)), c = actions.phaseCount(w.log, w.phase);
  const state = typeof s?.state === "string" && s.state ? s.state : c.n ? "running" : "waiting";
  const pics = [...new Set([...outputs.filter(isPicture), ...newestPictures(folder, 12)])].slice(0, 12);
  let updated: string | undefined; try { updated = fs.statSync(statusPath).mtime.toISOString(); } catch { /* none */ }
  return { log: w.log, phase: w.phase, folder, statusPath, state, ...(typeof s?.summary === "string" ? { summary: s.summary.slice(0, 4000) } : {}), outputs, blockers: list(s?.blockers),
    actions: c.n, ...(c.last ? { lastAction: c.last } : {}), pictures: pics.map((p) => ({ path: p, url: actions.fileUrlOf(w.log, p) })), ...(updated ? { updated } : {}) };
}
export function showOf(s: RecipeShow): MadeShow {
  const at = (p: string) => resolvePath(p), url = (p: string) => actions.fileUrlOf(s.log, p);
  const pictures = s.pictures.map(at).filter(isPicture).map((p) => ({ path: p, url: url(p) }));
  const mb = (p: string) => Math.round(fs.statSync(p).size / 1e5) / 10;
  const models = (s.models ?? []).map((m) => ({ ...m, path: at(m.path), clean: m.clean ? at(m.clean) : undefined })).filter((m) => fs.existsSync(m.path)).map(({ clean, cleanNote, ...m }) => ({ ...m, url: url(m.path), mb: mb(m.path),
    ...(clean && fs.existsSync(clean) ? { clean: { path: clean, url: url(clean), mb: mb(clean), ...(cleanNote ? { note: cleanNote } : {}) } } : {}) }));
  return { ...(s.caption ? { caption: s.caption } : {}), pictures, models };
}
/** GET /api/videos/:id/file for a file of a work node: inside its log's folder, or named in its log or STATUS files. Null when it is not. */
export function workFile(id: string, p: string): string | null {
  const { recipe } = loadRecipe(id);
  for (const log of new Set((recipe?.nodes ?? []).flatMap((n) => [...(n.work ? [n.work.log] : []), ...(n.show ? [n.show.log] : [])]))) { try { return actions.workFile(log, p); } catch { /* next */ } }
  return null;
}

/** GET /api/videos/:id/made */
export async function madeBoard(id: string, hidden: Set<string> = new Set()): Promise<MadeBoard> {
  const m = await man.getManifest(id), { recipe, gaps } = loadRecipe(id), dir = cacheDir(id);
  const have = new Set(fs.existsSync(dir) ? fs.readdirSync(dir) : []), enc = encodeURIComponent(id);
  const b = boardFrom(m, recipe, { thumb: (n) => (have.has(n) ? `/api/videos/${enc}/made/file/${encodeURIComponent(n)}` : undefined), fileUrl: (p) => (fs.existsSync(p) ? `/api/videos/${enc}/file?path=${encodeURIComponent(p)}` : undefined), plain: plainOf, hidden, work: workOf, show: showOf });
  return { ...b, gaps: [...gaps, ...b.gaps] };
}

/** GET /api/videos/:id/made/file/:name: only a plain file name of a picture or a sound, directly inside cache/made/<id>/. Anything else is 404. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*\.(jpg|jpeg|png|wav|mp3)$/;
export function madeFile(id: string, name: string): string {
  if (!NAME.test(name) || name.includes("..")) throw new HttpError(404, "no such file");
  const dir = realpathOrNull(cacheDir(id)), f = dir && realpathOrNull(path.join(dir, name));
  if (!dir || !f || path.dirname(f) !== dir || !fs.statSync(f).isFile()) throw new HttpError(404, "no such file");
  return f;
}
