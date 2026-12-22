// The Board tab: how a video was made, as a graph. Pure code (no React), so it can be checked on its own.
// Time runs left to right. Column 0 holds the input files, then the AI steps in time order, then the parts of the video.
import type { AiStep, Component, VideoManifest } from "@shared/types";
import { timeZone } from "@shared/models";
import { isLocal } from "./stepKind";

export type BoardEdgeKind = "started" | "file" | "part" | "source" | "prompt";
export type OutKind = Component["kind"];
export interface Unit { id: string; steps: AiStep[]; start: number; end: number; voice: boolean; folded: boolean; group?: string }
export interface SourceGroup { id: string; label: string; files: string[] }
export interface OutGroup { id: string; kind: OutKind; label: string; parts: Component[] }
export type BoardNode =
  | { id: string; type: "step"; x: number; y: number; w: number; h: number; col: number; unit: Unit }
  | { id: string; type: "source"; x: number; y: number; w: number; h: number; col: number; group: SourceGroup }
  | { id: string; type: "output"; x: number; y: number; w: number; h: number; col: number; group: OutGroup }
  /** The prompt block above a step (like an n8n trigger): what the step was asked. */
  | { id: string; type: "prompt"; x: number; y: number; w: number; h: number; col: number; stepId: string; unit: Unit };
export interface BoardEdge { id: string; source: string; target: string; kind: BoardEdgeKind; files: string[]; outKind?: OutKind; count?: number }
export interface BoardCol { x: number; w: number; label: string; sub: string; at: number | null }
export interface BoardGraph { nodes: BoardNode[]; edges: BoardEdge[]; cols: BoardCol[]; hidden: number }
export interface BoardOptions { fold: boolean; opened: string[]; localOnly: boolean; fileLines: boolean; /** a prompt block above each step that is not a voice take */ prompts?: boolean }

export const PROMPT_H = 68, PROMPT_GAP = 26;
/** True if this step gets a prompt block: every step but the voice takes (a voice step has no prompt to read). */
export const hasPrompt = (u: Unit) => !u.voice && !u.folded;
export const promptId = (stepId: string) => `prompt:${stepId}`;
export const STEP_W = 224, STEP_H = 92, SRC_W = 216, OUT_W = 264, COL_GAP = 84, ROW_GAP = 22, ROW_H = 24, SRC_H = 70;
const SAME_COL_MS = 90 * 60_000; // a step joins the column before it when nothing in that column feeds it and it starts within 90 min

/** The plain names of the part kinds, in the order the output column shows them. */
export const OUT_LABEL: Record<OutKind, string> = { voice: "Voice lines", caption: "Captions", graphic: "On-screen text", shot: "Pictures and shots", model: "3D models", music: "Music", sfx: "Sound effects" };
const OUT_ORDER: OutKind[] = ["voice", "caption", "graphic", "shot", "model", "music", "sfx"];
export const outH = (n: number) => 58 + Math.min(n, 4) * ROW_H;

const t = (iso: string) => { const n = Date.parse(iso); return Number.isFinite(n) ? n : 0; };
export const notUsed = (s: AiStep) => /\(not used\)/i.test(s.title) || s.status !== "ok";
/** Why a step is grey: "not used", "failed" or "stopped". */
export const unusedWord = (s: AiStep) => (s.status === "failed" ? "failed" : s.status === "cancelled" ? "stopped" : "not used");
export const lineOf = (s: AiStep) => Number(s.title.match(/\bline (\d+)/i)?.[1] ?? NaN);
/** Time that the AI worked. Old runs also have long waits between messages, which do not count. */
export const worked = (s: AiStep) => (typeof s.params?.activeMs === "number" ? (s.params.activeMs as number) : s.ms);

const HOME = /^\/home\/[^/]+\//;
/** A plain name for the folder of an input file. Files of one place share a name, so the board shows a few groups, not 70 nodes. */
export function folderOf(p: string): string {
  if (/^\/tmp\//.test(p)) return "Scratch files";
  if (/\/\.claude\/projects\/[^/]+\/memory\//.test(p)) return "AI memory notes";
  if (/\/\.claude\/projects\//.test(p)) return "Saved tool output";
  if (/\/\.claude\//.test(p)) return "AI tools and agents";
  const own = p.match(/\/videos\/[^/]+\/(?:tree|work)\/[^/]+\/(.+)$/)?.[1];
  if (own) return own.includes("/") ? `Project: ${own.split("/")[0]}` : "Project files";
  if (!p.startsWith("/")) return p.includes("/") ? `Project: ${p.split("/")[0]}` : "Project files";
  const code = p.replace(HOME, "~/").match(/^~\/([^/]+)\//);
  if (code) return `Folder: ${code[1]}`;
  if (/^\/mnt\//.test(p)) return "Big files (/mnt)";
  return "Other files";
}

/** Clock time: "6:52 am". */
export const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { timeZone: timeZone(), hour: "numeric", minute: "2-digit" }).replace(" AM", " am").replace(" PM", " pm");
export const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { timeZone: timeZone(), month: "short", day: "numeric" });

export function buildBoard(m: VideoManifest, o: BoardOptions): BoardGraph {
  const all = [...m.steps].sort((a, b) => a.start.localeCompare(b.start));
  const shown = o.localOnly ? all.filter((s) => isLocal(s.model)) : all, hidden = all.length - shown.length;

  // 1. units: a step, or all voice takes that one parent started, folded into one node
  const units: Unit[] = [], unitOf = new Map<string, string>(), voiceGroups = new Map<string, AiStep[]>();
  for (const s of shown) if (s.role === "voice") { const k = `voice:${s.parentId ?? "none"}`; voiceGroups.set(k, [...(voiceGroups.get(k) ?? []), s]); }
  const done = new Set<string>();
  for (const s of shown) {
    if (done.has(s.id)) continue;
    const g = s.role === "voice" ? `voice:${s.parentId ?? "none"}` : "", members = g ? voiceGroups.get(g)! : [];
    if (g && members.length > 1 && o.fold && !o.opened.includes(g)) {
      const u: Unit = { id: g, steps: members, start: Math.min(...members.map((x) => t(x.start))), end: Math.max(...members.map((x) => t(x.end))), voice: true, folded: true, group: g };
      units.push(u); for (const x of members) { unitOf.set(x.id, u.id); done.add(x.id); } continue;
    }
    units.push({ id: s.id, steps: [s], start: t(s.start), end: t(s.end), voice: s.role === "voice", folded: false, group: g && members.length > 1 ? g : undefined }); unitOf.set(s.id, s.id); done.add(s.id);
  }
  units.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));

  // 2. lines between steps
  const edges = new Map<string, BoardEdge>();
  const add = (source: string, target: string, kind: BoardEdgeKind, file?: string, outKind?: OutKind) => {
    if (source === target) return; const id = `${kind}:${source}>${target}`; let e = edges.get(id);
    if (!e) { e = { id, source, target, kind, files: [], outKind, count: 0 }; edges.set(id, e); }
    if (file && !e.files.includes(file)) e.files.push(file); e.count = (e.count ?? 0) + 1;
  };
  for (const s of shown) if (s.parentId && unitOf.has(s.parentId)) add(unitOf.get(s.parentId)!, unitOf.get(s.id)!, "started");
  // a file passes from the LAST step that wrote it before the reader started
  const writers = new Map<string, AiStep[]>();
  for (const s of all) for (const f of s.filesWritten) writers.set(f, [...(writers.get(f) ?? []), s]);
  for (const s of shown) for (const f of s.filesRead) {
    const w = (writers.get(f) ?? []).filter((x) => x.id !== s.id && t(x.start) < t(s.start) && unitOf.has(x.id)).at(-1); if (!w) continue;
    const a = unitOf.get(w.id)!, b = unitOf.get(s.id)!; if (a === b) continue;
    if (edges.has(`started:${a}>${b}`)) { edges.get(`started:${a}>${b}`)!.files.push(f); continue; } // one line is enough: the start line also names the file
    add(a, b, "file", f);
  }
  // 3. input files: read by a step, written by no step of this video
  const written = new Set(all.flatMap((s) => s.filesWritten)), byFolder = new Map<string, Set<string>>(), readers = new Map<string, Set<string>>();
  for (const s of shown) for (const f of s.filesRead) { if (written.has(f)) continue; const g = folderOf(f); if (!byFolder.has(g)) { byFolder.set(g, new Set()); readers.set(g, new Set()); } byFolder.get(g)!.add(f); readers.get(g)!.add(unitOf.get(s.id)!); }
  let groups = [...byFolder.entries()].map(([label, f]) => ({ label, files: [...f].sort() }));
  if (groups.length > 9) { // the smallest groups go into "Other files"
    groups.sort((a, b) => b.files.length - a.files.length); const rest = groups.slice(8), other = groups.find((g) => g.label === "Other files");
    groups = groups.slice(0, 8).filter((g) => g.label !== "Other files"); const files = [...rest.flatMap((g) => g.files), ...(other?.files ?? [])];
    for (const g of rest) { const r = readers.get(g.label)!; readers.set("Other files", new Set([...(readers.get("Other files") ?? []), ...r])); }
    groups.push({ label: "Other files", files: [...new Set(files)].sort() });
  }
  const sources: SourceGroup[] = groups.map((g) => ({ id: `src:${g.label}`, label: g.label, files: g.files }));
  for (const g of sources) for (const u of readers.get(g.label) ?? []) for (const f of g.files) if (units.find((x) => x.id === u)!.steps.some((s) => s.filesRead.includes(f))) add(g.id, u, "source", f);
  // 4. parts of the video, grouped by kind
  const outs: OutGroup[] = OUT_ORDER.map((k) => ({ id: `out:${k}`, kind: k, label: OUT_LABEL[k], parts: m.components.filter((c) => c.kind === k).sort((a, b) => a.f0 - b.f0) })).filter((g) => g.parts.length);
  for (const g of outs) for (const c of g.parts) for (const sid of c.stepIds) if (unitOf.has(sid)) add(unitOf.get(sid)!, g.id, "part", undefined, g.kind);
  // with "Local only" some kinds have no step left on the board: they go too
  for (let i = outs.length - 1; i >= 0; i--) if (![...edges.values()].some((e) => e.target === outs[i].id)) outs.splice(i, 1);

  // 5. columns: time order; a step stacks in the column before it when nothing there feeds it
  const cols: Unit[][] = [], into = (e: BoardEdge) => e.kind === "started" || e.kind === "file", feeds = new Map<string, Set<string>>();
  for (const e of edges.values()) if (into(e)) feeds.set(e.target, new Set([...(feeds.get(e.target) ?? []), e.source]));
  for (const u of units) {
    const last = cols.at(-1), f = feeds.get(u.id);
    if (last && u.start - last[0].start <= SAME_COL_MS && !last.some((x) => f?.has(x.id))) last.push(u); else cols.push([u]);
  }
  // 6. places. x by column; y close to the nodes that feed it, top to bottom in time order
  const nodes: BoardNode[] = [], yOf = new Map<string, number>(), colX: number[] = [];
  let x = 0; colX.push(x); x += SRC_W + COL_GAP;
  for (const _ of cols) { colX.push(x); x += STEP_W + COL_GAP; } colX.push(x);
  // sources: in the order of their first reader
  const firstUse = (g: SourceGroup) => Math.min(...[...(readers.get(g.label) ?? [])].map((u) => units.findIndex((x) => x.id === u)));
  sources.sort((a, b) => firstUse(a) - firstUse(b) || b.files.length - a.files.length);
  let y = 0; for (const g of sources) { const h = SRC_H; nodes.push({ id: g.id, type: "source", x: colX[0], y, w: SRC_W, h, col: 0, group: g }); yOf.set(g.id, y + h / 2); y += h + ROW_GAP; }
  const preds = new Map<string, string[]>(); for (const e of edges.values()) preds.set(e.target, [...(preds.get(e.target) ?? []), e.source]);
  /** Each node wants to sit level with the nodes that feed it (not counting the input files, unless only they feed it). Nodes never overlap. */
  const place = <I extends { id: string; h: number }>(items: I[], make: (it: I, y: number) => BoardNode, keepOrder: boolean) => {
    const want = items.map((it) => { const ps = (preds.get(it.id) ?? []).filter((p) => yOf.has(p)), main = ps.filter((p) => !p.startsWith("src:")), use = main.length ? main : ps; return { it, c: use.length ? use.reduce((a, p) => a + yOf.get(p)!, 0) / use.length - (it.h - ((it as { u?: Unit }).u ? STEP_H : it.h) / 2) : 0 }; });
    if (!keepOrder) want.sort((a, b) => a.c - b.c);
    // one stack, no gaps: its top is where the nodes, on average, want it (least squares), never above 0
    const off: number[] = []; let o = 0; for (const w of want) { off.push(o); o += w.it.h + ROW_GAP; }
    const top0 = Math.max(0, want.reduce((a, w, i) => a + w.c - off[i], 0) / want.length);
    want.forEach((w, i) => { const top = top0 + off[i], n = make(w.it, top); nodes.push(n); yOf.set(w.it.id, n.y + n.h / 2); });
  };
  // a step with a prompt block is one item: the block on top, the step under it. Its line height is the step's middle.
  const lift = (u: Unit) => (o.prompts && hasPrompt(u) ? PROMPT_H + PROMPT_GAP : 0);
  cols.forEach((c, i) => place(c.map((u) => ({ id: u.id, h: STEP_H + lift(u), u })), (it, top) => {
    const l = lift(it.u); if (l) nodes.push({ id: promptId(it.u.steps[0].id), type: "prompt", x: colX[i + 1], y: top, w: STEP_W, h: PROMPT_H, col: i + 1, stepId: it.u.steps[0].id, unit: it.u });
    return { id: it.id, type: "step", x: colX[i + 1], y: top + l, w: STEP_W, h: STEP_H, col: i + 1, unit: it.u };
  }, true));
  if (o.prompts) for (const n of nodes) if (n.type === "prompt") edges.set(`prompt:${n.id}`, { id: `prompt:${n.id}`, source: n.id, target: n.unit.id, kind: "prompt", files: [] });
  if (outs.length) place(outs.map((g) => ({ id: g.id, h: outH(g.parts.length), g })), (it, top) => ({ id: it.id, type: "output", x: colX[cols.length + 1], y: top, w: OUT_W, h: it.h, col: cols.length + 1, group: it.g }), false);

  // 7. the time ruler
  const ruler: BoardCol[] = [{ x: colX[0], w: SRC_W, label: "Files it read", sub: "", at: null }];
  let lastDay = "";
  cols.forEach((c, i) => { const a = c[0].start, b = Math.max(...c.map((u) => u.start)), d = day(a); ruler.push({ x: colX[i + 1], w: STEP_W, label: b - a > 5 * 60_000 ? `${clock(a)} to ${clock(b)}` : clock(a), sub: d !== lastDay ? d : "", at: a }); lastDay = d; });
  ruler.push({ x: colX[cols.length + 1], w: OUT_W, label: "In the video", sub: "", at: null });

  let out = [...edges.values()];
  if (!o.fileLines) out = out.filter((e) => e.kind !== "file" && e.kind !== "source");
  return { nodes, edges: out, cols: ruler, hidden };
}
