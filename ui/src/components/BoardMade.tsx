// The "What was made" view of the Board tab: the real things the video is built from, with pictures, and how they go together.
// Source data → program or model → what it made → shots → tracks → final video. A click shows where to change each thing.
import { createPortal } from "react-dom";
import { createContext, createElement, memo, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Background, BackgroundVariant, BaseEdge, EdgeLabelRenderer, getBezierPath, Handle, MiniMap, Position, ReactFlow, ReactFlowProvider, useReactFlow, useViewport, type Edge, type EdgeProps, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ArrowRight, Box, CircleHelp, Clapperboard, Cpu, Expand, Film, ListTree, Maximize, Minus, Plus, RefreshCw, Rows3, X } from "lucide-react";
import type { VideoManifest } from "@shared/types";
import type { MadeBoard, MadeEdge, MadeEdgeKind, MadeKind, MadeNode, MadeShow, MadeWork, PromptCard } from "@shared/made";
import { modelLabel } from "@shared/aiview";
import { use, type Studio } from "@/lib/store";
import { KINDS, WhereChip, type StepKindId } from "@/lib/stepKind";
import { isGroup, ITEMS_SHOWN, LAYER_LABEL, layoutMade, related, secText, thumbH, type MadeCard, type MadeCol } from "@/lib/madeLayout";
import { ago, many } from "@/lib/util";
import { cn } from "@/lib/utils";
import { CANVAS, DOTS, FarWatch, FileLine, FullPrompt, MonoBox, PlayButton, RunsChip, short, useOneSound, ViewSwitch, type BoardView } from "./board/common";

// ---- colours (SVG needs real colours)
const HEX: Record<StepKindId, string> = { "3d": "#c4b5fd", voice: "#7dd3fc", captions: "#fcd34d", music: "#f9a8d4", map: "#6ee7b7", text: "#d4d4d8", code: "#93c5fd", review: "#5eead4", research: "#5eead4" };
const KIND_OF: Record<MadeKind, StepKindId> = {
  imagery: "map", mapData: "map", facts: "research", script: "text", voiceRef: "voice", musicLib: "music", sfxLib: "music", font: "text",
  blender: "3d", render3d: "3d", overlay: "captions", tts: "voice", mix: "music", mux: "code", count: "map", llm: "text", code: "code",
  model3d: "3d", mapLayer: "map", voice: "voice", music: "music", sfx: "music", text: "text", captions: "captions", frames: "3d", shot: "3d", track: "code", video: "code",
};
/** Track colours as on the Timeline (the card swatch), and a lighter one for lines on the dark board. */
const TRACK: Record<string, { name: string; card: string; line: string }> = {
  picture: { name: "Picture", card: "#90be6d", line: "#90be6d" }, "3d": { name: "3D", card: "#b79ae0", line: "#b79ae0" }, text: { name: "Text", card: "#52525b", line: "#a1a1aa" }, captions: { name: "Captions", card: "#3f3f46", line: "#d4d4d8" },
  voice: { name: "Voice", card: "#52525b", line: "#7dd3fc" }, music: { name: "Music", card: "#2f6f5f", line: "#4fb39a" }, sfx: { name: "Sounds", card: "#f9c74f", line: "#f9c74f" },
};
const trackOf = (n: MadeNode) => { const k = n.id.replace(/^track:/, ""); if (TRACK[k]) return k; const t = n.title.toLowerCase(); return Object.keys(TRACK).find((x) => TRACK[x].name.toLowerCase() === t || t.startsWith(x)) ?? (/sound|sfx/.test(t) ? "sfx" : "text"); };
const SHOT_HEX = "#90be6d", FINAL_HEX = "#f4f4f5";
const hexOf = (n: MadeNode) => (n.layer === "shot" ? SHOT_HEX : n.layer === "final" ? FINAL_HEX : n.layer === "track" ? TRACK[trackOf(n)].line : HEX[KIND_OF[n.kind] ?? "code"]);
const iconOf = (n: MadeNode) => (n.layer === "shot" ? Clapperboard : n.layer === "final" ? Film : n.layer === "track" ? Rows3 : KINDS[KIND_OF[n.kind] ?? "code"].Icon);
const isModel = (n: MadeNode) => n.kind === "llm" || n.kind === "tts";
/** Far away a title fills the room under the picture: two lines of big letters. */
const FAR = { fontSize: 30, lineHeight: 1.0, WebkitLineClamp: 2 } as const;
/** Room for the column names on top and the legend below. */
/** The side panel: 400 px wide, 12 px from the edge. */
const PANEL = 412;
const FIT = { padding: { top: "64px", left: "24px", right: "24px", bottom: "96px" }, duration: 200 } as const;

interface Ctx { m: VideoManifest; b: MadeBoard; far: boolean; sel: string | null }
type GoActions = (log: string, phase?: string) => void;
const MadeCtx = createContext<Ctx>(null!);
export type MadeLoad = { state: "loading" } | { state: "error"; msg: string } | { state: "ok"; b: MadeBoard };

/** The whole view: its toolbar, then the board, a plain loading line or a plain error line. */
export function MadeView({ st, load, view, setView, goWho, goActions, goView, reload }: { st: Studio; load: MadeLoad; view: BoardView; setView: (v: BoardView) => void; goWho: (stepId: string) => void; goActions: GoActions; goView: (v: BoardView) => void; reload: () => void }) {
  if (load.state !== "ok") return <div className="flex h-full flex-col">
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-zinc-800 bg-card px-3"><ViewSwitch view={view} set={setView} /></div>
    <div className="grid flex-1 place-items-center" style={{ background: CANVAS }}>{load.state === "loading" ? <p data-made-loading className="text-base text-zinc-300">Loading what was made for this video…</p> : <p data-made-error className="max-w-xl px-6 text-center text-base text-amber-200">{load.msg}</p>}</div>
  </div>;
  return <ReactFlowProvider><MadeCanvas st={st} b={load.b} view={view} setView={setView} goWho={goWho} goActions={goActions} goView={goView} reload={reload} /></ReactFlowProvider>;
}

function MadeCanvas({ st, b, view, setView, goWho, goActions, goView, reload }: { st: Studio; b: MadeBoard; view: BoardView; setView: (v: BoardView) => void; goWho: (stepId: string) => void; goActions: GoActions; goView: (v: BoardView) => void; reload: () => void }) {
  const m = use(st, (s) => s.m)!, flow = useReactFlow(), wrap = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState<string | null>(null), [far, setFar] = useState(true), [gapsOpen, setGaps] = useState(false);
  // the board wraps its tall columns to fit the screen area, so it is measured (in steps, so small changes do not move the boxes)
  const area = useRef<HTMLDivElement>(null), [vs, setVs] = useState({ w: 1400, h: 640 });
  useEffect(() => { const el = area.current; if (!el) return; const ro = new ResizeObserver(([e]) => { const w = Math.round((e.contentRect.width - 48) / 100) * 100, h = Math.round((e.contentRect.height - 160) / 50) * 50; if (w > 300 && h > 200) setVs((v) => (v.w === w && v.h === h ? v : { w, h })); }); ro.observe(el); return () => ro.disconnect(); }, []);
  const g = useMemo(() => layoutMade(b, vs), [b, vs]);
  const ctx = useMemo<Ctx>(() => ({ m, b, far, sel }), [m, b, far, sel]);
  const near = useMemo(() => (sel ? related(b, sel) : null), [b, sel]);
  const nodes = useMemo<Node[]>(() => g.nodes.map((c) => ({ id: c.id, type: "made", position: { x: c.x, y: c.y }, width: c.w, height: c.h, data: { c }, draggable: false, connectable: false, selected: c.id === sel, className: near && !near.has(c.id) ? "opacity-25" : undefined })), [g.nodes, sel, near]);
  const at = useMemo(() => new Map(g.nodes.map((c) => [c.id, c])), [g.nodes]);
  const edges = useMemo<Edge[]>(() => g.edges.map((e) => { const a = at.get(e.source), z = at.get(e.target), back = !!a && !!z && z.x + z.w <= a.x;
    return { id: e.id, source: e.source, target: e.target, type: "made", ...(back ? { sourceHandle: "back", targetHandle: "back" } : {}), data: { e, dim: !!near && !(near.has(e.source) && near.has(e.target)) }, focusable: false }; }), [g.edges, at, near]);
  useOneSound(wrap);
  useEffect(() => { const t = setTimeout(() => void flow.fitView(FIT), 60); return () => clearTimeout(t); }, [flow, g]);
  const picked = g.nodes.find((c) => c.id === sel)?.n ?? null;
  useEffect(() => {
    const c = sel ? at.get(sel) : undefined, el = area.current; if (!c || !el) return;
    const { x, y, zoom } = flow.getViewport(), W = el.clientWidth - PANEL, left = x + c.x * zoom, right = left + c.w * zoom;
    if (right <= W - 16 && left >= 16) return;
    const z = c.w * zoom > W - 48 ? Math.max(0.2, (W - 48) / c.w) : zoom;
    void flow.setViewport({ x: (W - c.w * z) / 2 - c.x * z, y: z === zoom ? y : el.clientHeight / 2 - (c.y + c.h / 2) * z, zoom: z }, { duration: 250 });
  }, [sel, at, flow]);
  const goTo = (f0: number | undefined, cid?: string) => { if (f0 === undefined) return; st.player.seek(f0); if (cid) st.set({ sel: [cid] }); };
  const click = (c: MadeCard) => {
    if (c.n.layer === "shot") goTo(c.n.f0, c.n.componentIds[0]);
    setSel(c.id); // a second click keeps it (a double-click is two clicks); the X or a click on the empty board closes it
  };
  return <MadeCtx.Provider value={ctx}>
    <div ref={wrap} data-board-wrap data-board-view="made" className="flex h-full min-h-[420px] w-full flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-zinc-800 bg-card px-3">
        <ViewSwitch view={view} set={setView} />
        <Zoom />
        <button type="button" data-made-refresh onClick={reload} title="Read the board again (new STATUS files, pictures and AI actions)" className="flex h-7 items-center gap-1.5 rounded-md border border-zinc-600 bg-zinc-800 px-2.5 text-xs text-zinc-200 hover:border-sky-400/60"><RefreshCw className="size-3.5" />Refresh</button>
        {b.gaps.length > 0 && <div className="relative"><button type="button" data-gaps-button aria-expanded={gapsOpen} onClick={() => setGaps(!gapsOpen)} title="What the board could not find" className="flex h-7 items-center gap-1 rounded-full border border-amber-400/40 bg-amber-400/10 px-2.5 text-xs text-amber-200 hover:border-amber-300"><CircleHelp className="size-3.5" />{many(b.gaps.length, "gap")}</button>
          {gapsOpen && <div data-gaps className="absolute top-9 left-0 z-20 w-96 rounded-lg border border-zinc-600 bg-zinc-900 p-3 shadow-2xl"><p className="mb-1.5 text-xs font-medium text-zinc-200">What the board could not find or had to guess</p><Gaps gaps={b.gaps} /></div>}</div>}
        <span className="ml-auto hidden text-2xs text-zinc-500 xl:inline">Click a box to see where to change it. Click a shot to play it. Double-click to zoom in.</span>
      </div>
      <div ref={area} data-board className={cn("relative min-h-0 w-full flex-1 overflow-hidden", far && "far")} style={{ background: CANVAS }}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES} minZoom={0.1} maxZoom={1.6} fitView fitViewOptions={FIT} proOptions={{ hideAttribution: true }}
          nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} zoomOnDoubleClick={false} onlyRenderVisibleElements={false}
          onNodeClick={(_, n) => click((n.data as { c: MadeCard }).c)} onNodeDoubleClick={(_, n) => { setSel(n.id); setTimeout(() => void flow.fitView({ nodes: [{ id: n.id }], maxZoom: 1.1, duration: 250, padding: { top: "80px", left: "40px", bottom: "40px", right: `${PANEL + 40}px` } }), 40); }} onPaneClick={() => { setSel(null); setGaps(false); }} style={{ background: CANVAS }}>
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.3} color={DOTS} bgColor={CANVAS} />
          <MiniMap pannable zoomable ariaLabel="Small map of the board" bgColor="#17171a" maskColor="rgba(10,10,12,0.65)" nodeBorderRadius={6} nodeColor={(n) => hexOf((n.data as { c: MadeCard }).c.n)} style={{ right: picked ? 424 : 12, bottom: 12, width: 150, height: 84, margin: 0, border: "1px solid #3f3f46", borderRadius: 8 }} />
        </ReactFlow>
        <Ruler cols={g.cols} /><FarWatch far={far} set={setFar} />
        <Legend kinds={new Set(g.edges.map((e) => e.kind))} />
        {picked && <MadeSide n={picked} st={st} close={() => setSel(null)} goTo={goTo} goWho={goWho} goActions={goActions} goView={goView} />}
      </div>
    </div>
  </MadeCtx.Provider>;
}

function Zoom() {
  const flow = useReactFlow();
  const icon = (label: string, Icon: typeof Plus, f: () => void) => <button type="button" aria-label={label} title={label} onClick={f} className="grid size-7 place-items-center rounded-md text-zinc-300 hover:bg-zinc-700 hover:text-zinc-50"><Icon className="size-4" /></button>;
  return <div className="flex items-center rounded-lg border border-zinc-600 bg-zinc-800/95 p-0.5">{icon("Fit to screen", Maximize, () => void flow.fitView(FIT))}{icon("Zoom in", Plus, () => void flow.zoomIn({ duration: 150 }))}{icon("Zoom out", Minus, () => void flow.zoomOut({ duration: 150 }))}</div>;
}
/** The column names on top, moved with the board. */
function Ruler({ cols }: { cols: MadeCol[] }) {
  const { x, zoom } = useViewport();
  return <div aria-label="Columns" className="pointer-events-none absolute inset-x-0 top-0 z-[5] h-12 border-b border-zinc-700/70 bg-[#1d1d21]/90 backdrop-blur-[2px]">
    {cols.map((c, i) => { const w = c.w * zoom, narrow = w < 150; return <div key={c.layer} data-made-col={c.layer} className="absolute top-0 flex h-12 flex-col items-center justify-center overflow-hidden px-1 text-center leading-tight" style={{ left: x + c.x * zoom, width: w }}>
      <span className={cn("font-semibold text-zinc-50", narrow ? "text-xs" : "text-sm whitespace-nowrap")}><span className="mr-1 text-sky-300/80">{i + 1}.</span>{c.label}</span>{!narrow && <span className="text-2xs whitespace-nowrap text-zinc-400">{c.sub}</span>}
      <span aria-hidden className="absolute bottom-0 left-1/2 h-1.5 w-px bg-zinc-600" />
    </div>; })}
  </div>;
}
const EDGE_STYLE: Record<MadeEdgeKind, { w: number; dash?: string; word: string }> = {
  feeds: { w: 1.5, word: "Goes into" }, makes: { w: 2.2, word: "Made" }, in: { w: 1.6, dash: "6 5", word: "Is seen in" }, onto: { w: 2.2, word: "Goes onto" },
};
function Legend({ kinds }: { kinds: Set<MadeEdgeKind> }) {
  const row = (d: React.ReactNode, text: string) => kinds.has(text.startsWith("Goes into") ? "feeds" : text.startsWith("Made") ? "makes" : text.startsWith("Is seen") ? "in" : "onto") && <li className="flex items-center gap-2"><svg width="34" height="10" aria-hidden className="shrink-0">{d}</svg><span>{text}</span></li>;
  return <aside aria-label="What the lines mean" data-made-legend className="absolute bottom-3 left-3 z-[6] rounded-lg border border-zinc-700 bg-zinc-900/95 px-2.5 py-1.5 text-xs text-zinc-300 shadow-lg">
    <ul className="grid grid-cols-2 gap-x-4 gap-y-0.5">
      {row(<line x1="2" y1="5" x2="32" y2="5" stroke="#8b8b96" strokeWidth="1.5" />, "Goes into: data a program used")}
      {row(<line x1="2" y1="5" x2="32" y2="5" stroke={HEX["3d"]} strokeWidth="2.2" />, "Made: the program made this")}
      {row(<line x1="2" y1="5" x2="32" y2="5" stroke="#c4b5fd" strokeWidth="1.6" strokeDasharray="5 4" />, "Is seen in: it shows in this shot")}
      {row(<line x1="2" y1="5" x2="32" y2="5" stroke={TRACK.picture.line} strokeWidth="2.2" />, "Goes onto: a track of the final video")}
    </ul>
  </aside>;
}

// ---- lines
function edgeColour(e: MadeEdge, b: MadeBoard) {
  const n = (id: string) => b.nodes.find((x) => x.id === id);
  if (e.kind === "feeds") return "#8b8b96";
  if (e.kind === "in") return "#c4b5fd";
  if (e.kind === "makes") { const s = n(e.source); return s ? hexOf(s) : "#8b8b96"; }
  const t = n(e.target), s = n(e.source); return t?.layer === "track" ? TRACK[trackOf(t)].line : s?.layer === "track" ? TRACK[trackOf(s)].line : "#8b8b96";
}
function edgeText(e: MadeEdge, b: MadeBoard) {
  const t = (id: string) => b.nodes.find((x) => x.id === id)?.title ?? id, a = t(e.source), z = t(e.target);
  const words = e.kind === "feeds" ? `${a} goes into ${z}.` : e.kind === "makes" ? `${a} made ${z}.` : e.kind === "in" ? `${a} is seen in the shot “${z}”.` : `${a} goes onto ${z}.`;
  return e.label ? `${words} (${e.label})` : words;
}
const MadeEdgeView = memo(function MadeEdgeView({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps) {
  const { b } = useContext(MadeCtx), [hover, setHover] = useState(false), { e, dim } = data as { e: MadeEdge; dim: boolean };
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, curvature: 0.3 });
  const s = EDGE_STYLE[e.kind], colour = edgeColour(e, b), text = edgeText(e, b);
  return <>
    <BaseEdge id={id} path={path} interactionWidth={14} style={{ stroke: colour, strokeWidth: hover ? s.w + 1.4 : s.w, strokeDasharray: s.dash, opacity: dim ? 0.07 : 0.8, transition: "opacity 120ms" }} />
    <path d={path} fill="none" stroke="transparent" strokeWidth={14} style={{ pointerEvents: "stroke", cursor: "help" }} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} data-made-edge={e.kind}><title>{text}</title></path>
    <circle cx={targetX} cy={targetY} r={3} fill={colour} opacity={dim ? 0.07 : 1} />
    {hover && <EdgeLabelRenderer><div className="nodrag nopan pointer-events-none absolute z-10 max-w-80 rounded-md border border-zinc-600 bg-zinc-900 px-2 py-1 text-sm text-zinc-100 shadow-lg" style={{ transform: `translate(-50%, -120%) translate(${lx}px, ${ly}px)` }}>{text}</div></EdgeLabelRenderer>}
  </>;
});
const EDGE_TYPES = { made: MadeEdgeView };

// ---- cards
const dot = "!size-2.5 !min-w-0 !rounded-full !border-2 !border-[#1d1d21] !bg-zinc-400";
function Thumb({ src, w, label }: { src: string; w: number; label: string }) {
  const [bad, setBad] = useState(false);
  if (bad) return <div className="grid shrink-0 place-items-center bg-zinc-800 text-xs text-zinc-500" style={{ height: thumbH(w) }}>No picture</div>;
  return <img data-thumb src={src} alt={label} loading="lazy" decoding="async" draggable={false} onError={() => setBad(true)} className="block w-full shrink-0 bg-zinc-800 object-cover" style={{ height: thumbH(w) }} />;
}
const Shell = ({ c, selected, children, className, style }: { c: MadeCard; selected: boolean; children: React.ReactNode; className?: string; style?: React.CSSProperties }) =>
  <div data-made={c.n.layer} data-made-id={c.id} data-made-kind={c.n.kind} title={c.n.title} className={cn("relative flex h-full w-full cursor-pointer flex-col overflow-hidden rounded-xl border bg-[#2a2a2f] shadow-[0_2px_8px_rgba(0,0,0,0.35)] transition-[border-color,box-shadow,opacity] hover:border-zinc-400", selected ? "border-sky-300 shadow-[0_0_0_3px_rgba(125,211,252,0.3)]" : "border-[#4a4a52]", className)} style={style}>
    <Handle type="target" position={Position.Left} className={dot} isConnectable={false} />{children}<Handle type="source" position={Position.Right} className={dot} isConnectable={false} />
    <Handle id="back" type="source" position={Position.Left} className="!opacity-0" isConnectable={false} /><Handle id="back" type="target" position={Position.Right} className="!opacity-0" isConnectable={false} />
  </div>;

const MadeNodeView = memo(function MadeNodeView({ data, selected }: NodeProps) {
  const { m, far } = useContext(MadeCtx), c = (data as { c: MadeCard }).c, n = c.n, colour = hexOf(n), Icon = iconOf(n);
  const title = <p className={cn("font-semibold text-zinc-50", far ? "line-clamp-2" : "truncate text-[15px] leading-tight")} style={far ? FAR : undefined}>{n.title}</p>;
  if (n.layer === "process") {
    const word = isModel(n) ? "AI model" : "Program";
    return <Shell c={c} selected={!!selected} className="border-zinc-600 bg-[#17171b]">
      <div className="flex h-7 shrink-0 items-center gap-1.5 px-3 text-2xs font-semibold tracking-wide uppercase" style={{ background: colour + "30", color: colour }}><Cpu className="size-3.5" />{word}{n.runs && !far && <RunsChip runs={n.runs} className="ml-auto" />}</div>
      <div className="min-h-0 flex-1 px-3 py-2">{title}{!far && <><p className="mt-0.5 line-clamp-2 text-xs leading-snug text-zinc-400">{n.sub}</p></>}</div>
    </Shell>;
  }
  if (n.layer === "track") {
    const t = TRACK[trackOf(n)];
    return <Shell c={c} selected={!!selected} className="flex-row items-center gap-2.5 pr-3"><span aria-hidden className="h-full w-3 shrink-0" style={{ background: t.card, boxShadow: `inset -1px 0 0 ${t.line}55` }} /><div className="min-w-0 flex-1">{title}{!far && n.sub && <p className="truncate text-xs text-zinc-400">{n.sub}</p>}</div></Shell>;
  }
  const shot = n.layer === "shot", time = n.f0 !== undefined && n.f1 !== undefined ? secText(n.f0, n.f1, m.fps) : "", voiceText = n.kind === "voice" ? n.items?.[0]?.text ?? n.items?.[0]?.title : undefined;
  return <Shell c={c} selected={!!selected} style={{ borderTopColor: n.thumb ? undefined : colour }}>
    {n.thumb && <Thumb src={n.thumb} w={c.w} label={n.title} />}
    {shot && time && <span data-shot-time className="num absolute top-2 left-2 rounded-md bg-black/75 px-1.5 py-0.5 text-sm font-medium text-zinc-50">{time}</span>}
    {n.layer === "final" && <span className="absolute top-2 left-2 rounded-md bg-black/75 px-2 py-0.5 text-sm font-medium text-zinc-50">The final video</span>}
    <div className={cn("flex min-h-0 flex-1 items-start gap-2.5 px-3", far ? "pt-1" : "pt-2")}>
      {!n.thumb && !far && (n.audio ? <PlayButton src={n.audio} label={n.title} className="mt-0.5" /> : <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg" style={{ background: colour + "22", color: colour }}><Icon className="size-4" aria-hidden /></span>)}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5"><div className="min-w-0 flex-1">{title}</div>{isGroup(n) && <span data-count className="num shrink-0 rounded-full bg-zinc-700 px-2 text-xs leading-5 text-zinc-100">{n.items!.length}</span>}{n.thumb && n.audio && !far && <PlayButton src={n.audio} label={n.title} />}</div>
        {!far && <p className="truncate text-xs text-zinc-400">{shot ? n.sub ?? "" : n.sub}</p>}
        {!far && voiceText && <p data-spoken className="mt-0.5 line-clamp-2 text-xs leading-snug text-sky-100/90 italic">“{voiceText}”</p>}
      </div>
    </div>
    {!far && isGroup(n) && <ul className="px-3 pb-1.5">{n.items!.slice(0, ITEMS_SHOWN).map((it) => <li key={it.id} className="truncate text-xs leading-[19px] text-zinc-300">· {it.title}</li>)}</ul>}
  </Shell>;
});
const NODE_TYPES = { made: MadeNodeView };

// ---- the side panel: where to change it
function Sec({ title, children, name }: { title: string; children: React.ReactNode; name: string }) {
  return <section data-side-sec={name}><h4 className="mb-1.5 text-xs font-semibold tracking-wide text-zinc-400 uppercase">{title}</h4>{children}</section>;
}
function MadeSide({ n, st, close, goTo, goWho, goActions, goView }: { n: MadeNode; st: Studio; close: () => void; goTo: (f0: number | undefined, cid?: string) => void; goWho: (stepId: string) => void; goActions: GoActions; goView: (v: BoardView) => void }) {
  const { m, b } = useContext(MadeCtx), colour = hexOf(n), Icon = iconOf(n), time = n.f0 !== undefined && n.f1 !== undefined ? secText(n.f0, n.f1, m.fps) : "";
  return <aside aria-label="Details" data-board-side className="absolute top-14 right-3 bottom-3 z-[7] flex w-[400px] flex-col overflow-hidden rounded-xl border border-zinc-600 bg-zinc-900/97 shadow-2xl">
    <button type="button" aria-label="Close" onClick={close} className="absolute top-2 right-2 z-10 grid size-7 place-items-center rounded-md bg-zinc-900/80 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"><X className="size-4" /></button>
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-sm text-zinc-200">
      <div className="flex items-start gap-2.5 pr-8"><span className="grid size-10 shrink-0 place-items-center rounded-lg" style={{ background: colour + "22", color: colour }}><Icon className="size-5" /></span><div className="min-w-0"><p className="text-xs text-zinc-400">{LAYER_LABEL[n.layer]}</p><h3 className="text-lg leading-snug font-semibold text-zinc-50">{n.title}</h3>{n.sub && <p className="text-xs text-zinc-400">{n.sub}</p>}</div></div>
      {(n.thumb || n.audio || n.f0 !== undefined) && <div data-side-sec="picture" className="space-y-2">
        {n.thumb && <img src={n.thumb} alt={n.title} className="w-full rounded-lg bg-zinc-800 object-cover" style={{ aspectRatio: "16 / 9" }} />}
        {n.audio && <audio data-side-audio controls preload="none" src={n.audio} className="h-9 w-full" />}
        {n.f0 !== undefined && <button type="button" data-side-seek onClick={() => goTo(n.f0, n.componentIds[0])} className="flex h-8 items-center gap-1.5 rounded-md border border-zinc-600 bg-zinc-800 px-3 text-sm text-zinc-100 hover:border-sky-400/60"><ArrowRight className="size-4" />Show it in the player{time ? ` (${time})` : ""}</button>}
      </div>}
      {n.opens && <button type="button" data-open-view={n.opens} onClick={() => goView(n.opens!)} className="flex h-9 w-full items-center justify-center gap-2 rounded-md border border-sky-400/50 bg-sky-400/15 px-3 text-sm font-medium text-sky-50 hover:border-sky-300"><ListTree className="size-4" />{"Open the AI actions"}</button>}
      {n.work && <WorkSec w={n.work} vid={m.id} goActions={goActions} />}
      {n.show && <ShowSec s={n.show} />}
      {n.what && <Sec title="What it is" name="what"><p className="leading-relaxed">{n.what}</p></Sec>}
      {n.how && <Sec title="How it was made" name="how"><p className="leading-relaxed">{n.how}</p></Sec>}
      {n.runs && <Sec title="Where it ran" name="runs"><p className="flex items-center gap-2"><RunsChip runs={n.runs} />{n.runs.text}</p></Sec>}
      {!!n.knobs?.length && <Sec title="Settings" name="knobs"><table className="w-full text-sm"><tbody>{n.knobs.map((k, i) => <tr key={k.name + i} className="border-t border-zinc-800 align-top first:border-t-0"><td className="py-1 pr-2 text-zinc-400">{k.name}</td><td className="py-1 pr-2 font-medium text-zinc-50">{k.value}</td><td className="py-1 text-right">{k.path && <FileLink vid={m.id} path={k.path} line={k.line} />}</td></tr>)}</tbody></table></Sec>}
      {n.change.length > 0 && <Sec title="Change it here" name="change"><ul className="space-y-2.5">{n.change.map((c, i) => <li key={i} data-change><p className="mb-1 font-medium text-zinc-50">{c.what}</p><FileLine vid={m.id} path={c.path} line={c.line} /></li>)}</ul></Sec>}
      {n.rerun && <Sec title="Rebuild command" name="rerun"><p className="mb-1 text-xs text-zinc-400">Run this in a terminal to build it again</p><MonoBox text={n.rerun} name="rerun" max="max-h-32" /></Sec>}
      {n.stepIds.length > 0 && <Sec title={`Made by AI (${n.stepIds.length})`} name="ai"><AiRows ids={n.stepIds} m={m} prompts={b.prompts} goWho={goWho} /></Sec>}
      {isGroup(n) && <Sec title={`Items (${n.items!.length})`} name="items"><ul className="max-h-80 space-y-0.5 overflow-y-auto">{n.items!.map((it) => <li key={it.id}><button type="button" data-item={it.id} disabled={it.f0 === undefined} onClick={() => goTo(it.f0, it.componentId)} className="flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-left text-sm text-zinc-200 enabled:hover:bg-zinc-800"><span className="num w-12 shrink-0 text-xs text-zinc-500">{it.f0 !== undefined ? `${(it.f0 / m.fps).toFixed(1)} s` : ""}</span><span className="min-w-0 flex-1 truncate">{it.title}</span></button></li>)}</ul></Sec>}
      {n.layer === "final" && b.gaps.length > 0 && <Sec title="Gaps" name="gaps"><Gaps gaps={b.gaps} /></Sec>}
    </div>
  </aside>;
}
// ---- work in progress (a work box): state, pictures, outputs, and the way to its AI actions
const STATE: Record<string, { word: string; cls: string }> = {
  done: { word: "Done", cls: "bg-emerald-400/15 text-emerald-300" }, running: { word: "Working", cls: "bg-sky-400/15 text-sky-200" },
  blocked: { word: "Blocked", cls: "bg-rose-500/20 text-rose-200" }, waiting: { word: "Not started", cls: "bg-zinc-700/60 text-zinc-300" },
};
function WorkSec({ w, vid, goActions }: { w: MadeWork; vid: string; goActions: GoActions }) {
  const s = STATE[w.state] ?? { word: w.state, cls: "bg-amber-400/15 text-amber-200" }, [big, setBig] = useState<string | null>(null);
  return <section data-side-sec="work" className="space-y-2.5 rounded-lg border border-zinc-700 bg-zinc-800/40 p-3">
    <div className="flex flex-wrap items-center gap-2"><span data-work-state={w.state} className={cn("rounded-md px-2 py-0.5 text-xs font-semibold", s.cls)}>{s.word}</span>
      <span className="text-xs text-zinc-400">Phase {w.phase}{w.updated ? ` · STATUS written ${ago(w.updated)}` : " · no STATUS file yet"}</span></div>
    {w.summary && <p className="leading-relaxed">{w.summary}</p>}
    {w.blockers.length > 0 && <ul className="list-disc space-y-0.5 pl-4 text-xs text-rose-200">{w.blockers.map((b, i) => <li key={i}>{b}</li>)}</ul>}
    <button type="button" data-go-actions onClick={() => goActions(w.log, w.phase)} className="flex h-8 w-full items-center gap-2 rounded-md border border-sky-400/40 bg-sky-400/10 px-3 text-sm text-sky-100 hover:border-sky-300"><ListTree className="size-4" />See the AI actions of phase {w.phase} ({w.actions}){w.lastAction ? <span className="ml-auto text-2xs text-sky-200/70">last {ago(w.lastAction)}</span> : null}</button>
    {w.pictures.length > 0 && <div><p className="mb-1 text-xs text-zinc-400">Pictures ({w.pictures.length})</p><div data-work-pictures className="grid grid-cols-3 gap-1.5">{w.pictures.map((p) => <button key={p.path} type="button" onClick={() => setBig(p.url)} title={short(p.path)} className="overflow-hidden rounded-md border border-zinc-700 hover:border-sky-300"><img src={p.url} alt={short(p.path)} loading="lazy" className="aspect-video w-full bg-zinc-800 object-cover" /></button>)}</div></div>}
    {w.outputs.length > 0 && <div><p className="mb-1 text-xs text-zinc-400">Outputs ({w.outputs.length})</p><div className="space-y-1">{w.outputs.slice(0, 12).map((o) => <FileLine key={o} vid={vid} path={o} />)}</div></div>}
    <div className="space-y-1"><p className="text-xs text-zinc-400">Folder and STATUS file</p><MonoBox text={`${w.folder}\n${w.statusPath}`} name="work-paths" max="max-h-20" /></div>
    {big && createPortal(<div className="fixed inset-0 z-[100] grid place-items-center bg-black/75 p-6" onClick={() => setBig(null)}><img src={big} alt="" className="max-h-[85vh] max-w-[90vw] rounded-lg object-contain" /></div>, document.body)}
  </section>;
}
// ---- a test result box: caption, a 3D model to turn and zoom (<model-viewer>, loaded on first use), pictures
function ShowSec({ s }: { s: MadeShow }) {
  const [k, setK] = useState(0), [clean, setClean] = useState(false), [big, setBig] = useState(false), [pic, setPic] = useState<string | null>(null), model = s.models[k];
  const shown = model && (clean && model.clean ? { ...model.clean, title: `${model.title} (cleaned)` } : model), note = model && (clean && model.clean ? model.clean.note : model.note);
  return <section data-side-sec="show" className="space-y-2.5">
    {s.caption && <p data-show-caption className="rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-sm leading-snug font-medium text-amber-100">{s.caption}</p>}
    {model && <div>
      <div className="mb-1 flex flex-wrap items-center gap-1.5"><Box className="size-3.5 text-zinc-400" /><span className="text-xs text-zinc-400">3D model: drag to turn, scroll to zoom</span>
        <button type="button" data-viewer-big onClick={() => setBig(true)} className="ml-auto flex h-6 items-center gap-1 rounded-md border border-zinc-600 bg-zinc-800 px-2 text-2xs text-zinc-100 hover:border-sky-400/60"><Expand className="size-3" />Big</button></div>
      {s.models.length > 1 && <div className="mb-1.5 flex flex-wrap gap-1">{s.models.map((x, i) => <button key={x.path} type="button" data-viewer-pick={i} aria-pressed={i === k} onClick={() => { setK(i); setClean(false); }} className={cn("rounded-md border px-2 py-0.5 text-2xs", i === k ? "border-sky-300/70 bg-sky-400/20 text-sky-50" : "border-zinc-600 bg-zinc-800 text-zinc-300")}>{x.title} <span className="num text-zinc-400">{x.mb} MB</span></button>)}</div>}
      {model.clean && <div role="radiogroup" aria-label="Which mesh" className="mb-1.5 flex w-fit items-center rounded-lg border border-zinc-600 bg-zinc-800/95 p-0.5">{([["raw", "Raw AI output", model.mb], ["clean", "Cleaned", model.clean.mb]] as const).map(([v, t, size]) =>
        <button key={v} type="button" role="radio" data-viewer-mode={v} aria-checked={clean === (v === "clean")} onClick={() => setClean(v === "clean")} className={cn("h-6 rounded-md px-2.5 text-2xs", clean === (v === "clean") ? "bg-sky-400/20 font-medium text-sky-100" : "text-zinc-300 hover:text-zinc-50")}>{t} <span className="num text-zinc-400">{size} MB</span></button>)}</div>}
      {note && <p data-viewer-note className="mb-1.5 text-xs leading-snug text-zinc-300">{note}</p>}
      {!big && <Viewer key={shown.url} src={shown.url} alt={shown.title} className="h-72 w-full rounded-lg" />}
    </div>}
    {s.pictures.length > 0 && <div><p className="mb-1 text-xs text-zinc-400">Pictures ({s.pictures.length})</p><div data-show-pictures className="grid grid-cols-3 gap-1.5">{s.pictures.map((p) => <button key={p.path} type="button" onClick={() => setPic(p.url)} title={short(p.path)} className="overflow-hidden rounded-md border border-zinc-700 hover:border-sky-300"><img src={p.url} alt={short(p.path)} loading="lazy" className="aspect-square w-full bg-zinc-800 object-cover" /></button>)}</div></div>}
    {pic && createPortal(<div className="fixed inset-0 z-[100] grid place-items-center bg-black/75 p-6" onClick={() => setPic(null)}><img src={pic} alt="" className="max-h-[88vh] max-w-[92vw] rounded-lg object-contain" /></div>, document.body)}
    {big && model && createPortal(<div data-viewer-overlay className="fixed inset-0 z-[100] flex flex-col bg-black/90 p-4"><div className="mb-2 flex items-center gap-2 text-sm text-zinc-100">{shown.title}{note && <span className="text-xs text-zinc-400">· {note}</span>}<button type="button" aria-label="Close" onClick={() => setBig(false)} className="ml-auto grid size-8 place-items-center rounded-md bg-zinc-800 hover:bg-zinc-700"><X className="size-4" /></button></div><Viewer key={"big" + shown.url} src={shown.url} alt={shown.title} className="min-h-0 w-full flex-1 rounded-lg" /></div>, document.body)}
  </section>;
}
let mvLoad: Promise<unknown> | null = null;
/** <model-viewer> (Google, three.js): its script loads the first time a viewer shows. Neutral light, turn and zoom with the mouse or a finger.
 *  Each material is made double-sided and opaque on load, so faces that point in or a stray alpha never show as holes (Blender renders both sides too). */
function Viewer({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [ready, setReady] = useState(false), [err, setErr] = useState(""), ref = useRef<HTMLElement>(null);
  useEffect(() => { const el = ref.current as (HTMLElement & { model?: { materials: { setDoubleSided?: (v: boolean) => void; setAlphaMode?: (v: string) => void }[] } }) | null; if (!el) return;
    const fix = () => { for (const m of el.model?.materials ?? []) { m.setDoubleSided?.(true); m.setAlphaMode?.("OPAQUE"); } }; el.addEventListener("load", fix); return () => el.removeEventListener("load", fix); }, [ready, src]);
  useEffect(() => { let on = true; (mvLoad ??= import("@google/model-viewer")).then(() => on && setReady(true), (e) => on && setErr(String(e))); return () => { on = false; }; }, []);
  if (err) return <p className="text-xs text-rose-300">The 3D viewer can not load: {err}</p>;
  if (!ready) return <div className={cn("grid place-items-center bg-zinc-800 text-xs text-zinc-400", className)}>Loading the 3D viewer…</div>;
  return createElement("model-viewer", { ref, "data-viewer": "", src, alt, "camera-controls": "", "auto-rotate": "", "shadow-intensity": "0.6", exposure: "1.05", "environment-image": "neutral", "interaction-prompt": "none", loading: "eager" /* the panel scrolls: load the model also below the fold */, class: cn("block bg-[#d8d8dc]", className) });
}
const Gaps = ({ gaps }: { gaps: string[] }) => <ul className="list-disc space-y-1 pl-4 text-xs text-amber-200/90">{gaps.map((g, i) => <li key={i}>{g}</li>)}</ul>;
function FileLink({ vid, path, line }: { vid: string; path: string; line?: number }) {
  const [open, setOpen] = useState(false);
  return <>{open ? <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-6" onClick={() => setOpen(false)}><div className="w-[560px] max-w-full rounded-lg border border-zinc-600 bg-zinc-900 p-3 text-left" onClick={(e) => e.stopPropagation()}><FileLine vid={vid} path={path} line={line} /><p className="mt-2 text-2xs text-zinc-500">Click the path to see the lines. Click outside to close.</p></div></div> : null}
    <button type="button" onClick={() => setOpen(true)} title={`${path}${line ? `:${line}` : ""}`} className="num text-2xs text-sky-300 hover:underline">{path.split("/").pop()}{line ? `:${line}` : ""}</button></>;
}
function AiRows({ ids, m, prompts, goWho }: { ids: string[]; m: VideoManifest; prompts: PromptCard[]; goWho: (stepId: string) => void }) {
  const [all, setAll] = useState(false), shown = all ? ids : ids.slice(0, 6);
  return <><ul className="space-y-2">{shown.map((id) => <AiRow key={id} id={id} m={m} p={prompts.find((x) => x.stepId === id)} goWho={goWho} />)}</ul>
    {ids.length > 6 && <button type="button" onClick={() => setAll(!all)} className="mt-1 text-xs text-sky-300 hover:underline">{all ? "Show fewer" : `Show all ${ids.length}`}</button>}</>;
}
function AiRow({ id, m, p, goWho }: { id: string; m: VideoManifest; p?: PromptCard; goWho: (stepId: string) => void }) {
  const s = m.steps.find((x) => x.id === id), model = s?.model ?? p?.model ?? "", [open, setOpen] = useState(false), voice = s?.role === "voice";
  return <li data-ai-row={id} className="rounded-lg border border-zinc-700/80 bg-zinc-800/40 p-2.5">
    <p className="font-medium text-zinc-50">{s?.title ?? id}</p>
    <p className="mt-0.5 flex items-center gap-1.5 text-xs text-zinc-400">{modelLabel(model)}<WhereChip model={model} /></p>
    {!voice && <p className="mt-1 text-sm text-zinc-200">{p?.asked ? <><span className="text-zinc-400">Asked: </span>{p.asked}</> : s?.prompt.preview ? <span className="line-clamp-3"><span className="text-zinc-400">Prompt: </span>{s.prompt.preview}</span> : <span className="text-zinc-400">The prompt was not recorded.</span>}</p>}
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {!voice && <button type="button" data-show-prompt aria-expanded={open} onClick={() => setOpen(!open)} className="h-7 rounded-md border border-zinc-600 bg-zinc-800 px-2.5 text-xs text-zinc-100 hover:border-sky-400/60">{open ? "Hide prompt" : "Show prompt"}</button>}
      <button type="button" data-see-who onClick={() => goWho(id)} className="h-7 rounded-md border border-zinc-600 bg-zinc-800 px-2.5 text-xs text-zinc-100 hover:border-sky-400/60">See in Who made it</button>
    </div>
    {open && <div className="mt-2"><FullPrompt stepId={id} /></div>}
  </li>;
}
