// The Board tab, three views. "AI actions" (ActionsFeed.tsx): the lines of an ACTIONS.jsonl, live. "What was made" (default, BoardMade.tsx): the real things the video is built from, with pictures.
// "Who made it" (this file): the AI steps as a graph. Time runs left to right: input files, a prompt block over each step, then the parts of the video.
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Background, BackgroundVariant, BaseEdge, EdgeLabelRenderer, getBezierPath, Handle, MiniMap, Position, ReactFlow, ReactFlowProvider, useReactFlow, useViewport, type Edge, type EdgeProps, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ChevronsDownUp, ChevronsUpDown, ExternalLink, FolderOpen, Maximize, Minus, Plus, ScrollText, X } from "lucide-react";
import type { PromptCard } from "@shared/made";
import { ApiError, made } from "@/lib/api";
import { MadeView, type MadeLoad } from "./BoardMade";
import { ActionsView, type ActionsWant } from "./ActionsFeed";
import { FarWatch, FullPrompt, ViewSwitch, fmt, type BoardView } from "./board/common";
import type { Component, VideoManifest } from "@shared/types";
import { modelLabel } from "@shared/aiview";
import { use, type Studio } from "@/lib/store";
import { KINDS, stepKind, WhereChip, type StepKind, type StepKindId } from "@/lib/stepKind";
import { buildBoard, clock, day, lineOf, notUsed, unusedWord, OUT_LABEL, promptId, worked, type BoardEdge, type BoardEdgeKind, type BoardNode, type OutGroup, type OutKind, type SourceGroup, type Unit } from "@/lib/board";
import { dur, labelOf, many, spanText, ts } from "@/lib/util";
import { cn } from "@/lib/utils";

// ---- colours (SVG needs real colours, not Tailwind classes)
const HEX: Record<StepKindId, string> = { "3d": "#c4b5fd", voice: "#7dd3fc", captions: "#fcd34d", music: "#f9a8d4", map: "#6ee7b7", text: "#d4d4d8", code: "#93c5fd", review: "#5eead4", research: "#5eead4" };
const OUT_KIND: Record<OutKind, StepKindId> = { shot: "3d", model: "3d", voice: "voice", caption: "captions", music: "music", sfx: "music", graphic: "text" };
const CANVAS = "#1d1d21", DOTS = "#3f3f46", LINE = "#8b8b96", FAINT = "#52525b";
/** Room for the time ruler on top and the legend and small map below. */
const FIT = { padding: { top: "60px", left: "24px", right: "24px", bottom: "96px" }, duration: 200 } as const;
const FAR = { fontSize: 26, lineHeight: 1.08, WebkitLineClamp: 3 } as const;
const short = (p: string) => p.replace(/^.*\/videos\/[^/]+\/(?:tree|work)\/[^/]+\//, "").replace(/^\/home\/[^/]+\//, "~/");
const base = (p: string) => p.split("/").pop() ?? p;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

interface Ctx { m: VideoManifest; sel: string | null; partsOf: (u: Unit) => Component[]; kindOf: (u: Unit) => StepKind; goPart: (c: Component) => void; far: boolean; prompts: Map<string, PromptCard> }
const BoardCtx = createContext<Ctx>(null!);

/** The "What was made" data, once per video and page: the first open of the Board tab loads it. */
const madeCache = new Map<string, Promise<import("@shared/made").MadeBoard>>();
function useMade(id: string): { load: MadeLoad; reload: () => void } {
  const [s, set] = useState<MadeLoad>({ state: "loading" }), [n, setN] = useState(0);
  useEffect(() => {
    let on = true; set({ state: "loading" }); let p = madeCache.get(id); if (!p) { p = made(id); madeCache.set(id, p); p.catch(() => madeCache.delete(id)); }
    p.then((b) => on && set({ state: "ok", b })).catch((e) => on && set({ state: "error", msg: e instanceof ApiError && (e.status === 404 || e.status === 501) ? "The server has no 'What was made' data for this video yet." : `'What was made' can not be loaded: ${(e as Error).message}` }));
    return () => { on = false; };
  }, [id, n]);
  // work in progress : read the board again each 30 s while a phase is not done; it changes only when the data did
  const live = s.state === "ok" && s.b.nodes.some((x) => x.work && x.work.state !== "done");
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => { if (document.hidden) return; made(id).then((b) => set((old) => (old.state === "ok" && JSON.stringify(old.b) === JSON.stringify(b) ? old : (madeCache.set(id, Promise.resolve(b)), { state: "ok", b })))).catch(() => {}); }, 30_000);
    return () => clearInterval(t);
  }, [id, live]);
  return { load: s, reload: () => { madeCache.delete(id); setN((x) => x + 1); } };
}

/** The tab. It loads only when the owner opens it. Both views stay as they are when the owner switches between them. */
export default function Board({ st }: { st: Studio }) {
  const id = use(st, (s) => s.m)!.id, { load, reload } = useMade(id);
  const [view, setView] = useState<BoardView>("made"), [whoSeen, setWhoSeen] = useState(false), [want, setWant] = useState<{ step: string; n: number } | null>(null);
  const [actSeen, setActSeen] = useState(false), [actWant, setActWant] = useState<ActionsWant | null>(null);
  const go = (v: BoardView) => { if (v === "who") setWhoSeen(true); if (v === "actions") setActSeen(true); setView(v); };
  const goWho = (step: string) => { setWant((w) => ({ step, n: (w?.n ?? 0) + 1 })); go("who"); };
  const goActions = (log: string, phase?: string) => { setActWant((w) => ({ log, ...(phase ? { phase } : {}), n: (w?.n ?? 0) + 1 })); go("actions"); };
  const workLog = load.state === "ok" ? load.b.nodes.find((x) => x.work)?.work?.log : undefined;
  const prompts = useMemo(() => new Map((load.state === "ok" ? load.b.prompts : []).map((p) => [p.stepId, p])), [load]);
  return <div className="h-full w-full">
    <div className={cn("h-full w-full", view !== "made" && "hidden")}><MadeView st={st} load={load} view={view} setView={go} goWho={goWho} goActions={goActions} goView={go} reload={reload} /></div>
    {whoSeen && <div className={cn("h-full w-full", view !== "who" && "hidden")}><ReactFlowProvider><Canvas st={st} view={view} setView={go} want={want} prompts={prompts} /></ReactFlowProvider></div>}
    {actSeen && <div className={cn("h-full w-full", view !== "actions" && "hidden")}><ActionsView view={view} setView={go} want={actWant} defaultLog={workLog} /></div>}
  </div>;
}

function Canvas({ st, view, setView, want, prompts }: { st: Studio; view: BoardView; setView: (v: BoardView) => void; want: { step: string; n: number } | null; prompts: Map<string, PromptCard> }) {
  const m = use(st, (s) => s.m)!, flow = useReactFlow();
  const [fold, setFold] = useState(true), [opened, setOpened] = useState<string[]>([]), [localOnly, setLocal] = useState(false), [fileLines, setFileLines] = useState(true);
  const [sel, setSel] = useState<string | null>(null), [far, setFar] = useState(true);
  const g = useMemo(() => buildBoard(m, { fold, opened, localOnly, fileLines, prompts: true }), [m, fold, opened, localOnly, fileLines]);
  const byStep = useMemo(() => { const r = new Map<string, Component[]>(); for (const c of m.components) for (const id of c.stepIds) r.set(id, [...(r.get(id) ?? []), c]); return r; }, [m]);
  const partsOf = useCallback((u: Unit) => [...new Set(u.steps.flatMap((s) => byStep.get(s.id) ?? []))].sort((a, b) => a.f0 - b.f0), [byStep]);
  const kindOf = useCallback((u: Unit) => { if (u.voice) return KINDS.voice; const p = partsOf(u), k = new Set(p.map((c) => OUT_KIND[c.kind])); return stepKind(u.steps[0], k.size === 1 ? p : []); }, [partsOf]);
  const goPart = useCallback((c: Component) => { st.player.seek(c.f0); st.set({ sel: [c.id] }); }, [st]);
  const ctx = useMemo<Ctx>(() => ({ m, sel, partsOf, kindOf, goPart, far, prompts }), [m, sel, partsOf, kindOf, goPart, far, prompts]);

  // the lines next to the picked node stay bright, the rest go dim
  const near = useMemo(() => { if (!sel) return null; const s = new Set([sel]); for (const e of g.edges) if (e.source === sel || e.target === sel) { s.add(e.source); s.add(e.target); } return s; }, [sel, g.edges]);
  const nodes = useMemo<Node[]>(() => g.nodes.map((n) => ({ id: n.id, type: n.type, position: { x: n.x, y: n.y }, width: n.w, height: n.h, data: { b: n }, draggable: false, connectable: false, selected: n.id === sel, className: near && !near.has(n.id) ? "opacity-40" : undefined })), [g.nodes, sel, near]);
  const edges = useMemo<Edge[]>(() => g.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, type: "flow", ...(e.kind === "prompt" ? { sourceHandle: "bottom", targetHandle: "top" } : {}), data: { e, dim: !!near && !(e.source === sel || e.target === sel) }, focusable: false })), [g.edges, near, sel]);

  // the picked node can disappear after a filter change
  useEffect(() => { if (sel && !g.nodes.some((n) => n.id === sel)) setSel(null); }, [g.nodes, sel]);
  // fit once the nodes are measured, and again after a filter changes the board
  useEffect(() => { const t = setTimeout(() => void flow.fitView(FIT), 60); return () => clearTimeout(t); }, [flow, fold, opened.length, localOnly, fileLines, m.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // "See in Who made it": pick the box of that step (a folded voice box opens) and zoom to it
  const seen = useRef(0);
  useEffect(() => {
    if (!want || want.n === seen.current) return;
    const u = g.nodes.find((n) => n.type === "step" && n.unit.steps.some((s) => s.id === want.step));
    if (!u) { if (localOnly) { setLocal(false); return; } const s = m.steps.find((x) => x.id === want.step); const grp = s?.role === "voice" ? `voice:${s.parentId ?? "none"}` : ""; if (grp && !opened.includes(grp)) { setOpened((o) => [...o, grp]); return; } seen.current = want.n; return; }
    seen.current = want.n; setSel(u.id); const t = setTimeout(() => void flow.fitView({ nodes: [{ id: u.id }], maxZoom: 1, duration: 250 }), 120); return () => clearTimeout(t);
  }, [want, g.nodes, flow, localOnly, opened, m.steps]);
  const picked = g.nodes.find((n) => n.id === sel) ?? null;
  const click = (n: BoardNode) => {
    if (n.type === "step" && n.unit.folded) { setOpened((o) => [...o, n.unit.group!]); setSel(null); return; }
    setSel(sel === n.id ? null : n.id);
  };
  const fold1 = (group: string) => { setOpened((o) => o.filter((x) => x !== group)); setSel(group); };

  return (
    <BoardCtx.Provider value={ctx}>
      <div data-board-wrap data-board-view="who" className="flex h-full min-h-[420px] w-full flex-col">
      <Toolbar view={view} setView={setView} fold={fold} setFold={(f) => { setFold(f); setOpened([]); }} localOnly={localOnly} setLocal={setLocal} fileLines={fileLines} setFileLines={setFileLines} hidden={g.hidden} />
      <div data-board className={cn("relative min-h-0 w-full flex-1 overflow-hidden", far && "far")} style={{ background: CANVAS }}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES} minZoom={0.15} maxZoom={1.6} fitView fitViewOptions={FIT} proOptions={{ hideAttribution: true }}
          nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} zoomOnDoubleClick={false} onlyRenderVisibleElements={false}
          onNodeClick={(_, n) => click((n.data as { b: BoardNode }).b)} onNodeDoubleClick={(_, n) => void flow.fitView({ nodes: [{ id: n.id }], maxZoom: 1.1, duration: 250 })} onPaneClick={() => setSel(null)} style={{ background: CANVAS }}>
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.3} color={DOTS} bgColor={CANVAS} />
          <MiniMap pannable zoomable ariaLabel="Small map of the board" bgColor="#17171a" maskColor="rgba(10,10,12,0.65)" nodeBorderRadius={6} nodeColor={(n) => miniColour((n.data as { b: BoardNode }).b, kindOf)} style={{ right: picked ? 344 : 12, bottom: 12, width: 150, height: 84, margin: 0, border: "1px solid #3f3f46", borderRadius: 8 }} />
        </ReactFlow>
        <Ruler cols={g.cols} /><FarWatch far={far} set={setFar} />
        <Legend />
        {picked && <Side n={picked} st={st} close={() => setSel(null)} fold1={fold1} />}
      </div>
      </div>
    </BoardCtx.Provider>
  );
}
const miniColour = (b: BoardNode, kindOf: (u: Unit) => StepKind) => (b.type === "prompt" ? "#38bdf8" : b.type === "step" ? HEX[kindOf(b.unit).kind] : b.type === "output" ? HEX[OUT_KIND[b.group.kind]] : "#71717a");

// ---- time ruler: the column times, moved with the board
function Ruler({ cols }: { cols: { x: number; w: number; label: string; sub: string; at: number | null }[] }) {
  const { x, zoom } = useViewport();
  return <div aria-label="Time" className="pointer-events-none absolute inset-x-0 top-0 z-[5] h-12 border-b border-zinc-700/70 bg-[#1d1d21]/90 backdrop-blur-[2px]">
    {cols.map((c, i) => { const left = x + c.x * zoom, w = Math.max(64, c.w * zoom); return <div key={i} data-ruler={i} className="absolute top-0 flex h-12 flex-col items-center justify-center text-center leading-tight" style={{ left: left + (c.w * zoom - w) / 2, width: w }}>
      {c.sub && <span className="text-2xs text-sky-300/80">{c.sub}</span>}<span className={cn("text-xs whitespace-normal", c.at === null ? "text-zinc-400 italic" : "font-medium text-zinc-200")}>{c.label}</span>
      <span aria-hidden className="absolute bottom-0 left-1/2 h-1.5 w-px bg-zinc-600" />
    </div>; })}
  </div>;
}

// ---- controls and filters
function Toolbar({ view, setView, fold, setFold, localOnly, setLocal, fileLines, setFileLines, hidden }: { view: BoardView; setView: (v: BoardView) => void; fold: boolean; setFold: (v: boolean) => void; localOnly: boolean; setLocal: (v: boolean) => void; fileLines: boolean; setFileLines: (v: boolean) => void; hidden: number }) {
  const flow = useReactFlow();
  const chip = (on: boolean, text: string, set: () => void, name: string) => <button type="button" data-chip={name} aria-pressed={on} onClick={set} className={cn("h-7 rounded-full border px-3 text-xs transition-colors", on ? "border-sky-400/60 bg-sky-400/15 text-sky-100" : "border-zinc-600 bg-zinc-800/90 text-zinc-300 hover:border-zinc-500 hover:text-zinc-100")}>{text}</button>;
  const icon = (label: string, Icon: typeof Plus, f: () => void) => <button type="button" aria-label={label} title={label} onClick={f} className="grid size-7 place-items-center rounded-md text-zinc-300 hover:bg-zinc-700 hover:text-zinc-50"><Icon className="size-4" /></button>;
  return <div className="flex h-11 shrink-0 items-center gap-2 border-b border-zinc-800 bg-card px-3">
    <ViewSwitch view={view} set={setView} />
    <div className="flex items-center rounded-lg border border-zinc-600 bg-zinc-800/95 p-0.5 shadow-lg">{icon("Fit to screen", Maximize, () => void flow.fitView(FIT))}{icon("Zoom in", Plus, () => void flow.zoomIn({ duration: 150 }))}{icon("Zoom out", Minus, () => void flow.zoomOut({ duration: 150 }))}</div>
    {chip(localOnly, hidden ? `Local only (${many(hidden, "cloud step")} hidden)` : "Local only", () => setLocal(!localOnly), "local")}
    {chip(fold, "Hide voice takes", () => setFold(!fold), "takes")}
    {chip(!fileLines, "Hide file lines", () => setFileLines(!fileLines), "files")}
    <span className="ml-auto hidden text-2xs text-zinc-500 xl:inline">Double-click a box to zoom in.</span>
  </div>;
}
function Legend() {
  const row = (d: React.ReactNode, text: string) => <li className="flex items-center gap-2"><svg width="34" height="10" aria-hidden className="shrink-0">{d}</svg><span>{text}</span></li>;
  return <aside aria-label="What the lines mean" className="absolute bottom-3 left-3 z-[6] rounded-lg border border-zinc-700 bg-zinc-900/95 px-2.5 py-1.5 text-2xs text-zinc-300 shadow-lg">
    <ul className="grid grid-cols-2 gap-x-4 gap-y-0.5">
      {row(<line x1="2" y1="5" x2="32" y2="5" stroke={LINE} strokeWidth="2" />, "Started by: one step started the next")}
      {row(<line x1="2" y1="5" x2="32" y2="5" stroke={LINE} strokeWidth="1.6" strokeDasharray="5 4" />, "Passed a file: a step read what an earlier step wrote")}
      {row(<line x1="2" y1="5" x2="32" y2="5" stroke={HEX.captions} strokeWidth="2" />, "Made a part: the step made this part of the video")}
      {row(<line x1="2" y1="5" x2="32" y2="5" stroke={FAINT} strokeWidth="1" />, "Read a file: the step read a file it started from")}
      {row(<line x1="2" y1="5" x2="32" y2="5" stroke={PROMPT_HEX} strokeWidth="2" />, "Prompt: what the step was asked")}
    </ul>
  </aside>;
}

// ---- lines
const PROMPT_HEX = "#38bdf8";
const EDGE_STYLE: Record<BoardEdgeKind, { w: number; dash?: string; colour: string }> = { prompt: { w: 2, colour: PROMPT_HEX }, started: { w: 2, colour: LINE }, file: { w: 1.6, dash: "6 5", colour: LINE }, part: { w: 2, colour: LINE }, source: { w: 1, colour: FAINT } };
function edgeText(e: BoardEdge, m: VideoManifest) {
  const files = e.files.map(base), list = files.length > 4 ? `${files.slice(0, 4).join(", ")} and ${files.length - 4} more` : files.join(", ");
  if (e.kind === "started") return files.length ? `Started it. It also passed ${list}.` : "Started it.";
  if (e.kind === "file") return `Passed ${list}.`;
  if (e.kind === "prompt") return "The prompt this step was given. Click the prompt box to read it.";
  if (e.kind === "source") return `Read ${many(e.files.length, "file")}: ${list}.`;
  const n = m.components.filter((c) => c.kind === e.outKind).length; return `Made ${e.count} of the ${n} ${OUT_LABEL[e.outKind!].toLowerCase()}.`;
}
const FlowEdge = memo(function FlowEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps) {
  const { m } = useContext(BoardCtx), [hover, setHover] = useState(false), { e, dim } = data as { e: BoardEdge; dim: boolean };
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, curvature: 0.35 });
  const s = EDGE_STYLE[e.kind], colour = e.kind === "part" ? HEX[OUT_KIND[e.outKind!]] : s.colour;
  return <>
    <BaseEdge id={id} path={path} interactionWidth={14} style={{ stroke: colour, strokeWidth: hover ? s.w + 1.2 : s.w, strokeDasharray: s.dash, opacity: dim ? 0.12 : e.kind === "part" ? 0.75 : 0.9, transition: "opacity 120ms" }} />
    <path d={path} fill="none" stroke="transparent" strokeWidth={14} style={{ pointerEvents: "stroke", cursor: "help" }} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} data-edge={e.kind}><title>{edgeText(e, m)}</title></path>
    <circle cx={targetX} cy={targetY} r={3} fill={colour} opacity={dim ? 0.12 : 1} />
    {hover && <EdgeLabelRenderer><div className="nodrag nopan pointer-events-none absolute z-10 max-w-72 rounded-md border border-zinc-600 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 shadow-lg" style={{ transform: `translate(-50%, -120%) translate(${lx}px, ${ly}px)` }}>{edgeText(e, m)}</div></EdgeLabelRenderer>}
  </>;
});
const EDGE_TYPES = { flow: FlowEdge };

// ---- nodes
const dot = "!size-2.5 !min-w-0 !rounded-full !border-2 !border-[#1d1d21] !bg-zinc-400";
const Shell = ({ children, selected, colour, className, ...rest }: { children: React.ReactNode; selected: boolean; colour?: string; className?: string } & React.HTMLAttributes<HTMLDivElement>) =>
  <div {...rest} className={cn("relative flex h-full w-full cursor-pointer items-center gap-2.5 rounded-xl border bg-[#2a2a2f] px-2.5 shadow-[0_2px_8px_rgba(0,0,0,0.35)] transition-[border-color,box-shadow] hover:border-zinc-400", selected ? "border-sky-300 shadow-[0_0_0_3px_rgba(125,211,252,0.25)]" : "border-[#4a4a52]", className)} style={colour ? { borderLeftColor: selected ? undefined : colour, borderLeftWidth: 3 } : undefined}>{children}</div>;
const Tile = ({ Icon, colour, big }: { Icon: StepKind["Icon"]; colour: string; big?: boolean }) =>
  <span className={cn("grid shrink-0 place-items-center rounded-lg", big ? "size-12" : "size-11")} style={{ background: colour + "22", color: colour }}><Icon className={big ? "size-6" : "size-5"} aria-hidden /></span>;

function takeText(u: Unit) { const lines = new Set(u.steps.map(lineOf).filter((n) => Number.isFinite(n))); return `Voice: ${many(lines.size, "line")}, ${many(u.steps.length, "take")}`; }
function unitTitle(u: Unit) { return u.folded ? takeText(u) : u.steps[0].title.replace(/\s*\(not used\)\s*$/i, ""); }

const StepNode = memo(function StepNode({ data, selected }: NodeProps) {
  const { kindOf, far } = useContext(BoardCtx), b = (data as { b: BoardNode }).b as Extract<BoardNode, { type: "step" }>, u = b.unit, s = u.steps[0], k = kindOf(u), colour = HEX[k.kind];
  const unused = u.folded ? u.steps.filter(notUsed).length : notUsed(s) ? 1 : 0, gone = !u.folded && unused > 0, ms = u.folded ? u.end - u.start : worked(s);
  return <Shell selected={!!selected} colour={colour} data-node="step" data-step={u.folded ? undefined : s.id} data-group={u.folded ? u.group : undefined} className={cn(gone && "opacity-55 saturate-50")} title={`${unitTitle(u)}${u.folded ? "\nClick to show each take." : ""}`}>
    <Handle type="target" position={Position.Left} className={dot} isConnectable={false} />
    <Handle type="target" id="top" position={Position.Top} className={dot} isConnectable={false} />
    {!far && <Tile Icon={k.Icon} colour={colour} />}
    <div className="min-w-0 flex-1">
      <p className="line-clamp-2 text-sm leading-tight font-medium text-zinc-50" style={far ? FAR : undefined}>{unitTitle(u)}</p>
      {!far && <><p className="mt-1 flex items-center gap-1.5 text-2xs text-zinc-400"><span className="truncate">{modelLabel(s.model)}</span><WhereChip model={s.model} /></p>
      <p className="mt-0.5 truncate text-2xs text-zinc-500"><span className="num">{clock(u.start)}</span> · {ms > 0 ? dur(ms) : "time not recorded"}{gone ? <> · <b className="font-medium text-zinc-300">{unusedWord(s)}</b></> : unused ? ` · ${unused} not used` : ""}</p></>}
    </div>
    {u.folded && <span className="absolute -top-2 -right-2 grid h-5 min-w-5 place-items-center rounded-full border border-zinc-600 bg-zinc-800 px-1 text-2xs text-zinc-200">{u.steps.length}</span>}
    <Handle type="source" position={Position.Right} className={dot} isConnectable={false} />
  </Shell>;
});

const SourceNode = memo(function SourceNode({ data, selected }: NodeProps) {
  const { far } = useContext(BoardCtx), g = ((data as { b: BoardNode }).b as Extract<BoardNode, { type: "source" }>).group, list = g.files.slice(0, 30).map(short).join("\n") + (g.files.length > 30 ? `\nand ${g.files.length - 30} more` : "");
  return <Shell selected={!!selected} data-node="source" title={`${g.label}\n\n${list}`}>
    {!far && <Tile Icon={FolderOpen} colour="#a1a1aa" />}
    <div className="min-w-0 flex-1"><p className="line-clamp-2 text-sm font-medium text-zinc-100" style={far ? FAR : undefined}>{g.label}</p>{!far && <p className="text-2xs text-zinc-400">{many(g.files.length, "file")} it started from</p>}</div>
    <Handle type="source" position={Position.Right} className={dot} isConnectable={false} />
  </Shell>;
});

const OutputNode = memo(function OutputNode({ data, selected }: NodeProps) {
  const { m, goPart, far } = useContext(BoardCtx), g = ((data as { b: BoardNode }).b as Extract<BoardNode, { type: "output" }>).group, k = KINDS[OUT_KIND[g.kind]], colour = HEX[k.kind];
  return <div data-node="output" className={cn("relative flex h-full w-full flex-col rounded-xl border bg-[#2a2a2f] shadow-[0_2px_8px_rgba(0,0,0,0.35)]", selected ? "border-sky-300" : "border-[#4a4a52]")} style={{ borderLeftColor: colour, borderLeftWidth: 3 }}>
    <Handle type="target" position={Position.Left} className={dot} isConnectable={false} style={{ top: 26 }} />
    <div className="flex h-[52px] shrink-0 items-center gap-2.5 px-2.5">{!far && <Tile Icon={k.Icon} colour={colour} />}<div className="min-w-0"><p className="truncate text-sm font-medium text-zinc-50" style={far ? FAR : undefined}>{g.label}{far ? ` (${g.parts.length})` : ""}</p>{!far && <p className="text-2xs text-zinc-400">{g.parts.length} in the video · click one to see it</p>}</div></div>
    <ul className="nowheel nodrag nopan min-h-0 flex-1 overflow-y-auto border-t border-zinc-700/70 py-0.5">{g.parts.map((c) => <li key={c.id}><button type="button" data-part={c.id} onClick={(e) => { e.stopPropagation(); goPart(c); }} title={`Go to ${labelOf(c)} (${spanText(c.f0, c.f1, m.fps)})`} className="flex h-6 w-full items-center gap-2 px-2.5 text-left text-xs text-zinc-300 hover:bg-zinc-700/60 hover:text-zinc-50"><span className="num w-9 shrink-0 text-zinc-500">{ts(c.f0, m.fps)}</span><span className="truncate">{labelOf(c)}</span></button></li>)}</ul>
  </div>;
});
/** The prompt block over a step, like an n8n trigger: the plain "Asked" line, or a hint to read the full prompt. */
const PromptNode = memo(function PromptNode({ data, selected }: NodeProps) {
  const { prompts, far } = useContext(BoardCtx), b = (data as { b: BoardNode }).b as Extract<BoardNode, { type: "prompt" }>, p = prompts.get(b.stepId), s = b.unit.steps[0];
  return <div data-node="prompt" data-prompt={b.stepId} title="Click to read the full prompt" className={cn("relative flex h-full w-full cursor-pointer flex-col justify-center rounded-lg border border-dashed bg-sky-950/50 px-2.5 shadow-[0_2px_8px_rgba(0,0,0,0.3)] hover:border-sky-300", selected ? "border-sky-300 shadow-[0_0_0_3px_rgba(125,211,252,0.25)]" : "border-sky-400/50")}>
    <p className="flex items-center gap-1 text-2xs font-semibold tracking-wide text-sky-300 uppercase" style={far ? { fontSize: 20 } : undefined}><ScrollText className="size-3.5" />Prompt{!far && <span className="ml-auto font-normal tracking-normal text-sky-200/60 normal-case">{fmt(p?.promptChars ?? s.prompt.chars)} chars</span>}</p>
    {!far && <p className={cn("mt-0.5 line-clamp-2 text-xs leading-snug", p?.asked || s.prompt.preview ? "text-zinc-100" : "text-zinc-400 italic")}>{p?.asked ?? (s.prompt.preview || "The prompt was not recorded")}</p>}
    <Handle type="source" id="bottom" position={Position.Bottom} className={dot} isConnectable={false} />
  </div>;
});
const NODE_TYPES = { step: StepNode, source: SourceNode, output: OutputNode, prompt: PromptNode };

// ---- the side panel
function Side({ n, st, close, fold1 }: { n: BoardNode; st: Studio; close: () => void; fold1: (group: string) => void }) {
  const { m, partsOf, kindOf, goPart } = useContext(BoardCtx);
  return <aside aria-label="Details" data-board-side className="absolute top-14 right-3 bottom-3 z-[7] flex w-80 flex-col overflow-hidden rounded-xl border border-zinc-600 bg-zinc-900/97 shadow-2xl">
    <button type="button" aria-label="Close" onClick={close} className="absolute top-2 right-2 grid size-7 place-items-center rounded-md text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"><X className="size-4" /></button>
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-sm">
      {n.type === "prompt" ? <PromptSide n={n} /> : n.type === "step" ? <StepSide u={n.unit} m={m} st={st} parts={partsOf(n.unit)} kind={kindOf(n.unit)} goPart={goPart} fold1={fold1} /> : n.type === "source" ? <SourceSide g={n.group} /> : <OutSide g={n.group} m={m} goPart={goPart} />}
    </div>
  </aside>;
}
function StepSide({ u, m, st, parts, kind, goPart, fold1 }: { u: Unit; m: VideoManifest; st: Studio; parts: Component[]; kind: StepKind; goPart: (c: Component) => void; fold1: (g: string) => void }) {
  const s = u.steps[0], read = [...new Set(u.steps.flatMap((x) => x.filesRead))], wrote = [...new Set(u.steps.flatMap((x) => x.filesWritten))], at = (iso: string) => `${day(Date.parse(iso))}, ${clock(Date.parse(iso))}`;
  const byKind = new Map<OutKind, Component[]>(); for (const c of parts) byKind.set(c.kind, [...(byKind.get(c.kind) ?? []), c]);
  return <>
    <div className="flex items-start gap-2.5 pr-7"><Tile Icon={kind.Icon} colour={HEX[kind.kind]} /><div className="min-w-0"><p className="text-2xs text-zinc-400">{kind.label}</p><h3 className="text-base leading-snug font-medium text-zinc-50">{unitTitle(u)}</h3></div></div>
    <dl className="grid grid-cols-[72px_1fr] gap-x-2 gap-y-1.5 text-sm">
      <dt className="text-zinc-400">Model</dt><dd className="flex flex-wrap items-center gap-1.5"><span title={s.model}>{modelLabel(s.model)}</span><WhereChip model={s.model} /></dd>
      <dt className="text-zinc-400">Started</dt><dd>{at(s.start)}</dd>
      <dt className="text-zinc-400">Worked</dt><dd>{u.folded || u.steps.length > 1 ? `${many(u.steps.length, "take")}, ${dur(u.end - u.start)} in all` : worked(s) > 0 ? dur(worked(s)) : "not recorded"}</dd>
      {notUsed(s) && u.steps.length === 1 && <><dt className="text-zinc-400">Used</dt><dd className="text-amber-200">{s.status === "ok" ? "No. This result is not in the video." : s.status === "failed" ? "No. This step failed." : "No. This step was stopped."}</dd></>}
    </dl>
    {u.steps.length > 1 && <div><p className="mb-1 text-xs font-medium text-zinc-300">The takes</p><ul className="space-y-0.5 text-xs">{u.steps.map((x) => <li key={x.id} className={cn("flex gap-2", notUsed(x) ? "text-zinc-500" : "text-zinc-200")}><span className="min-w-0 flex-1 truncate">{x.title.replace(/\s*\(not used\)/, "")}</span>{notUsed(x) && <span>{unusedWord(x)}</span>}</li>)}</ul></div>}
    {u.group && !u.folded && <button type="button" onClick={() => fold1(u.group!)} className="flex items-center gap-1.5 text-xs text-sky-300 hover:underline"><ChevronsDownUp className="size-3.5" />Fold the voice takes into one box</button>}
    {u.folded && <p className="flex items-center gap-1.5 text-xs text-zinc-400"><ChevronsUpDown className="size-3.5" />Click the box to show each take.</p>}
    <Files title="It read" files={read} />
    <Files title="It wrote" files={wrote} />
    <div><p className="mb-1.5 text-xs font-medium text-zinc-300">Parts it made ({parts.length})</p>{parts.length ? <div className="space-y-2">{[...byKind].map(([k, cs]) => <div key={k}><p className="mb-1 text-2xs text-zinc-400">{OUT_LABEL[k]} ({cs.length})</p><div className="flex flex-wrap gap-1">{cs.slice(0, 8).map((c) => <button key={c.id} type="button" data-goto={c.id} onClick={() => goPart(c)} title={labelOf(c)} className="max-w-full truncate rounded-md border border-zinc-700 bg-zinc-800 px-1.5 py-0.5 text-2xs text-zinc-200 hover:border-sky-400/60 hover:text-sky-100">Go to {ts(c.f0, m.fps)} {clip(labelOf(c), 18)}</button>)}{cs.length > 8 && <span className="self-center text-2xs text-zinc-500">and {cs.length - 8} more</span>}</div></div>)}</div> : <p className="text-xs text-zinc-500">It made no part of the video directly.</p>}</div>
    {u.steps.length === 1 && <button type="button" data-open-inspect onClick={() => openInInspect(st, s.id)} className="flex h-8 items-center gap-1.5 rounded-md border border-zinc-600 bg-zinc-800 px-3 text-sm text-zinc-100 hover:border-sky-400/60"><ExternalLink className="size-4" />Open in Inspect</button>}
  </>;
}
function PromptSide({ n }: { n: Extract<BoardNode, { type: "prompt" }> }) {
  const { prompts } = useContext(BoardCtx), p = prompts.get(n.stepId), s = n.unit.steps[0];
  return <>
    <div className="flex items-start gap-2.5 pr-7"><span className="grid size-11 shrink-0 place-items-center rounded-lg bg-sky-400/15 text-sky-300"><ScrollText className="size-5" /></span><div className="min-w-0"><p className="text-2xs text-zinc-400">The prompt of</p><h3 className="text-base leading-snug font-medium text-zinc-50">{unitTitle(n.unit)}</h3><p className="mt-0.5 flex items-center gap-1.5 text-2xs text-zinc-400">{modelLabel(s.model)}<WhereChip model={s.model} /></p></div></div>
    {p?.asked && <div><p className="mb-1 text-xs font-medium text-zinc-300">Asked, in plain words</p><p className="text-sm">{p.asked}</p>{p.by && <p className="mt-0.5 text-2xs text-zinc-500">Summary: {p.by}</p>}</div>}
    <FullPrompt stepId={n.stepId} />
  </>;
}
function Files({ title, files }: { title: string; files: string[] }) {
  const [all, setAll] = useState(false), shown = all ? files : files.slice(0, 6);
  return <div><p className="mb-1 text-xs font-medium text-zinc-300">{title} ({files.length ? many(files.length, "file") : "nothing recorded"})</p>
    {files.length > 0 && <ul className="num space-y-0.5 text-2xs text-zinc-400">{shown.map((f) => <li key={f} className="truncate" title={f}>{short(f)}</li>)}</ul>}
    {files.length > 6 && <button type="button" onClick={() => setAll(!all)} className="mt-1 text-2xs text-sky-300 hover:underline">{all ? "Show less" : `Show all ${files.length}`}</button>}</div>;
}
function SourceSide({ g }: { g: SourceGroup }) {
  return <><div className="flex items-start gap-2.5 pr-7"><Tile Icon={FolderOpen} colour="#a1a1aa" /><div><p className="text-2xs text-zinc-400">Files it started from</p><h3 className="text-base font-medium text-zinc-50">{g.label}</h3></div></div>
    <p className="text-xs text-zinc-400">The steps read these files. No step of this video wrote them.</p>
    <ul className="num space-y-0.5 text-2xs text-zinc-300">{g.files.map((f) => <li key={f} className="truncate" title={f}>{short(f)}</li>)}</ul></>;
}
function OutSide({ g, m, goPart }: { g: OutGroup; m: VideoManifest; goPart: (c: Component) => void }) {
  const k = KINDS[OUT_KIND[g.kind]];
  return <><div className="flex items-start gap-2.5 pr-7"><Tile Icon={k.Icon} colour={HEX[k.kind]} /><div><p className="text-2xs text-zinc-400">Parts of the video</p><h3 className="text-base font-medium text-zinc-50">{g.label} ({g.parts.length})</h3></div></div>
    <ul className="space-y-0.5">{g.parts.map((c) => <li key={c.id}><button type="button" onClick={() => goPart(c)} className="flex w-full gap-2 rounded px-1 py-0.5 text-left text-xs text-zinc-300 hover:bg-zinc-800"><span className="num w-9 shrink-0 text-zinc-500">{ts(c.f0, m.fps)}</span><span className="truncate">{labelOf(c)}</span></button></li>)}</ul></>;
}

/** Switch to Inspect and open this step in "All AI steps". Inspect keeps that list's state, so the board clicks the row for the owner. */
function openInInspect(st: Studio, id: string) {
  st.set({ tab: "inspect", sel: [], focus: false, sheet: null });
  let n = 0; const tick = () => {
    const row = document.querySelector<HTMLElement>(`[data-allstep="${CSS.escape(id)}"]`), b = row?.querySelector<HTMLButtonElement>(":scope > button");
    if (!b) { const sec = document.querySelector<HTMLButtonElement>('[data-section="allsteps"] button[aria-expanded="false"]'); if (sec) sec.click(); if (++n < 90) requestAnimationFrame(tick); return; }
    if (b.getAttribute("aria-expanded") !== "true") b.click(); row!.scrollIntoView({ block: "start" });
  };
  requestAnimationFrame(tick);
}

