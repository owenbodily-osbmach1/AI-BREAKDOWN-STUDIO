import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Lock, Minus, Plus, Scan } from "lucide-react";
import type { Component, Lock as LockT, Note, TrackId, VideoManifest } from "@shared/types";
import { mediaUrl } from "@/lib/api";
import { use, type Studio } from "@/lib/store";
import { labelOf, nameOf, pack, spanText, targetText, tc, ts } from "@/lib/util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { STATUS, StatusIcon, Tip } from "./bits";

const LANES: [TrackId, string][] = [["picture", "Picture"], ["3d", "3D"], ["text", "Text"], ["captions", "Captions"], ["voice", "Voice"], ["music", "Music"], ["sfx", "Sounds"]];
const LOOK: Record<TrackId, string> = { picture: "bg-[#90be6d] text-zinc-950", "3d": "bg-[#b79ae0] text-zinc-950", text: "bg-zinc-600 text-zinc-50", captions: "bg-zinc-700 text-zinc-100", voice: "bg-zinc-600 text-zinc-50", music: "bg-[#2f6f5f] text-zinc-50", sfx: "bg-[#f9c74f]" };
const RULER = 22, ONE = 20, MANY = 17, LABEL = 160, SHOWN: Partial<Record<TrackId, number>> = { text: 3 };
interface LaneBox { id: TrackId; label: string; cs: Component[]; rows: number; row: Map<string, number>; all: number; h: number }
/** A busy lane shows its first rows; the label has a button for the rest. */
export function lanesOf(m: VideoManifest, open?: Set<TrackId>): LaneBox[] { return LANES.filter(([id]) => m.components.some((c) => c.track === id)).map(([id, label]) => { // an empty lane (no sounds in a video) is not shown
    const cs = m.components.filter((c) => c.track === id), p = id === "sfx" ? { rows: 1, row: new Map<string, number>() } : pack(cs), rows = open?.has(id) ? p.rows : Math.min(p.rows, SHOWN[id] ?? 2); return { id, label, cs: cs.filter((c) => (p.row.get(c.id) ?? 0) < rows), row: p.row, rows, all: p.rows, h: (rows > 1 ? rows * MANY : ONE) + 4 }; }); }
export const timelineHeight = (m: VideoManifest) => Math.min(292, RULER + lanesOf(m).reduce((a, l) => a + l.h, 0) + ONE + 4 + 10);

export function Timeline({ st }: { st: Studio }) {
  const m = use(st, (s) => s.m)!, range = use(st, (s) => s.range), notes = use(st, (s) => s.notes), draft = use(st, (s) => s.draft), compareJobs = use(st, (s) => s.jobs);
  const [openLanes, setOpenLanes] = useState<Set<TrackId>>(new Set()), lanes = useMemo(() => lanesOf(m, openLanes), [m, openLanes]), box = useRef<HTMLDivElement>(null), head = useRef<HTMLDivElement>(null), slider = useRef<HTMLDivElement>(null), [w, setW] = useState(0), [zoom, setZoom] = useState(1), hold = useRef<{ f: number; x: number } | null>(null);
  const ppf = (Math.max(200, w) * zoom) / m.frames, live = useRef({ ppf, zoom }); live.current = { ppf, zoom };
  useLayoutEffect(() => { const el = box.current!; const ro = new ResizeObserver(() => setW(el.clientWidth - LABEL - 10)); ro.observe(el); return () => ro.disconnect(); }, []);
  const zoomTo = useCallback((z: number, clientX?: number) => { const el = box.current!, r = el.getBoundingClientRect(), { ppf: k, zoom: z0 } = live.current; z = Math.max(1, Math.min(16, z)); if (z === z0) return; const headX = LABEL + st.player.pos * k - el.scrollLeft, x = clientX !== undefined ? clientX - r.left : headX > LABEL && headX < r.width ? headX : r.width / 2; hold.current = { f: (x - LABEL + el.scrollLeft) / k, x }; setZoom(z); }, [st]);
  useLayoutEffect(() => { const h = hold.current; if (h && box.current) { box.current.scrollLeft = h.f * ppf - (h.x - LABEL); hold.current = null; } }, [ppf]);
  // the playhead and the "now" read-outs move without React
  useEffect(() => {
    const el = box.current!, all = [...el.querySelectorAll<HTMLElement>("[data-clip]")].map((x) => ({ x, a: +x.dataset.f0!, b: +x.dataset.f1!, on: false }));
    const now = lanes.map((l) => ({ l, out: el.querySelector<HTMLElement>(`[data-now="${l.id}"]`), last: "" }));
    const draw = (f: number) => {
      const x = (f + 0.5) * live.current.ppf; if (head.current) head.current.style.transform = `translateX(${x}px)`;
      slider.current?.setAttribute("aria-valuenow", String(f)); slider.current?.setAttribute("aria-valuetext", `${(f / m.fps).toFixed(1)} seconds`);
      for (const c of all) { const on = f >= c.a && f < c.b; if (on !== c.on) { c.on = on; c.x.toggleAttribute("data-lit", on); } }
      for (const n of now) { const c = n.l.id === "sfx" ? n.l.cs.findLast((q) => f >= q.f0 && f < q.f0 + m.fps) : n.l.cs.find((q) => f >= q.f0 && f < q.f1), t = c ? labelOf(c) : ""; if (t !== n.last && n.out) { n.out.textContent = t; n.last = t; } }
      if (live.current.zoom > 1 && st.player.playing) { const s = el.scrollLeft, v = el.clientWidth - LABEL; if (x < s || x > s + v - 40) el.scrollLeft = Math.max(0, x - 60); }
    };
    draw(st.player.pos); return st.player.on(draw);
  }, [m, lanes, ppf, st]);
  useEffect(() => { const el = box.current!; const f = (e: WheelEvent) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); zoomTo(live.current.zoom * Math.exp(-e.deltaY / 240), e.clientX); }; el.addEventListener("wheel", f, { passive: false }); return () => el.removeEventListener("wheel", f); }, [zoomTo]);
  useEffect(() => { const f = (e: Event) => zoomTo(live.current.zoom * ((e as CustomEvent).detail > 0 ? 1.5 : 1 / 1.5)); addEventListener("studio:zoom", f); return () => removeEventListener("studio:zoom", f); }, [zoomTo]);

  // one pointer rule for all lanes: click = pick or seek, drag = range; on the ruler, drag = scrub
  const drag = useRef<{ x: number; f: number; ruler: boolean; id?: string; moved: boolean; shift: boolean } | null>(null);
  const frameAt = (x: number) => { const r = box.current!.getBoundingClientRect(); return Math.max(0, Math.min(m.frames - 1, Math.floor((x - r.left - LABEL + box.current!.scrollLeft) / ppf))); };
  const down = (e: React.PointerEvent) => { if (e.button || (e.target as HTMLElement).closest("[data-note],[data-label]")) return; const f = frameAt(e.clientX), ruler = !!(e.target as HTMLElement).closest("[data-ruler]"); drag.current = { x: e.clientX, f, ruler, id: (e.target as HTMLElement).closest<HTMLElement>("[data-clip]")?.dataset.clip, moved: false, shift: e.shiftKey }; e.currentTarget.setPointerCapture(e.pointerId); if (ruler) st.player.seek(f); };
  const move = (e: React.PointerEvent) => { const d = drag.current; if (!d) return; const f = frameAt(e.clientX); if (d.ruler) { st.player.seek(f); return; } if (!d.moved && Math.abs(e.clientX - d.x) < 5) return; d.moved = true; const r: [number, number] = [Math.min(d.f, f), Math.max(d.f, f) + 1]; st.set({ range: r, rangeIn: null, ...(st.s.draft ? { draft: { ...st.s.draft, range: r } } : {}) }); };
  const up = () => { const d = drag.current; drag.current = null; if (!d || d.ruler || d.moved) return; if (d.id) st.select(d.id, d.shift); else if (!st.s.draft) st.set({ sel: [] }); if (!st.s.draft && !d.shift) st.player.seek(d.f); };
  const toggle = useCallback((id: TrackId) => setOpenLanes((o) => { const n = new Set(o); if (!n.delete(id)) n.add(id); return n; }), []);
  const step = [1, 2, 5, 10, 15, 30, 60].find((s) => s * m.fps * ppf >= 64) ?? 60, ticks = Array.from({ length: Math.floor(m.frames / m.fps / step) + 1 }, (_, i) => i * step);
  const changes = compareJobs.find((j) => j.state === "ready" && j.result)?.changes.filter((c) => !c.decision) ?? [];
  return (
    <section aria-label="Timeline" className="relative h-full border-t bg-card">
      <div className="absolute top-0 left-0 z-30 flex h-[22px] items-center gap-0.5 bg-card pl-1.5" style={{ width: LABEL }}>
        <Tip text="Zoom out (-)"><Button variant="ghost" size="icon-xs" className="h-5 text-zinc-400" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => zoomTo(zoom / 1.5)}><Minus /></Button></Tip>
        <Tip text="Zoom in (= or Ctrl + scroll)"><Button variant="ghost" size="icon-xs" className="h-5 text-zinc-400" aria-label="Zoom in" onClick={() => zoomTo(zoom * 1.5)}><Plus /></Button></Tip>
        {zoom > 1 && <Tip text="Show the whole video"><Button variant="ghost" size="icon-xs" className="h-5 text-zinc-400" aria-label="Show the whole video" onClick={() => { setZoom(1); box.current!.scrollLeft = 0; }}><Scan /></Button></Tip>}
      </div>
      <div ref={box} className="h-full overflow-auto" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; }}>
        <div className="relative select-none" style={{ width: LABEL + m.frames * ppf + 10 }}>
          <div className="sticky top-0 z-20 flex bg-card" style={{ height: RULER }}>
            <div className="sticky left-0 z-10 shrink-0 bg-card" style={{ width: LABEL }} />
            <div ref={slider} data-ruler role="slider" tabIndex={0} aria-label="Position" aria-valuemin={0} aria-valuemax={m.frames - 1} className="relative cursor-ew-resize" style={{ width: m.frames * ppf }}>{ticks.map((t) => <span key={t} className="num pointer-events-none absolute top-0 h-full border-l border-zinc-700 pl-1 text-2xs leading-[20px] text-zinc-500" style={{ left: t * m.fps * ppf }}>{ts(t * m.fps, m.fps)}</span>)}</div>
          </div>
          {lanes.map((l) => <Lane key={l.id} st={st} l={l} ppf={ppf} m={m} toggle={toggle} />)}
          <div className="relative flex border-t border-zinc-800" style={{ height: ONE + 4 }}>
            <LaneLabel name="Notes" />
            <div className="relative" style={{ width: m.frames * ppf }}>
              {changes.map((c) => <span key={c.id} className={cn("absolute inset-y-0.5 rounded-sm", c.lockHit ? "bg-rose-500/30" : c.requested ? "bg-sky-400/25" : "bg-amber-400/30")} style={{ left: c.f0 * ppf, width: Math.max(3, (c.f1 - c.f0) * ppf) }} />)}
              {notes.filter((n) => !["accepted", "closed"].includes(n.status)).map((n) => <NoteMark key={n.id} st={st} n={n} ppf={ppf} m={m} />)}
              {draft && <span className="breathe absolute top-1/2 size-3 -translate-1/2 rounded-full bg-rose-400" style={{ left: (draft.frame + 0.5) * ppf }} />}
            </div>
          </div>
          <div className="pointer-events-none absolute inset-y-0" style={{ left: LABEL }}>
            {range && <div data-range className="absolute inset-y-0 border-x-2 border-yellow-400 bg-yellow-400/20" style={{ left: range[0] * ppf, width: Math.max(2, (range[1] - range[0]) * ppf) }} />}
            <div ref={head} data-playhead className="absolute inset-y-0 left-0 w-0"><div className="absolute inset-y-0 -left-px w-0.5 bg-white" /><div className="absolute top-0 -left-[5px] size-[10px] rounded-b-full bg-white" /></div>
          </div>
        </div>
      </div>
    </section>
  );
}
const LaneLabel = ({ name, id, more, open, toggle }: { name: string; id?: string; more?: number; open?: boolean; toggle?: () => void }) => <div data-label className="sticky left-0 z-10 flex shrink-0 items-center gap-2 border-r border-zinc-800 bg-card pr-2 pl-3 text-2xs" style={{ width: LABEL }}><span className="w-[50px] shrink-0 text-zinc-400">{name}</span><span data-now={id} className="min-w-0 flex-1 truncate text-zinc-200" />{toggle && (more || open) ? <button onClick={toggle} aria-expanded={open} aria-label={open ? `Fewer rows of ${name}` : `${more} more rows of ${name}`} className="num shrink-0 rounded-sm bg-zinc-800 px-1 leading-4 text-zinc-300 hover:bg-zinc-700">{open ? "less" : `+${more}`}</button> : null}</div>;
function NoteMark({ st, n, ppf, m }: { st: Studio; n: Note; ppf: number; m: VideoManifest }) {
  return (
    <Tip text={`${ts(n.frame, m.fps)} ${STATUS[n.status].word}: ${n.text || "(box only)"}`}>
      <button data-note={n.id} aria-label={`${STATUS[n.status].word} note, ${targetText(m, n)}: ${n.text}`} onClick={() => { st.player.pause(); st.player.seek(n.frame); st.set({ openNote: n.id, tab: "notes" }); }} className="absolute inset-y-0 w-4 -translate-x-1/2" style={{ left: (n.frame + 0.5) * ppf }}><span className="flex size-4 items-center justify-center rounded-full bg-zinc-900"><StatusIcon s={n.status} /></span></button>
    </Tip>
  );
}
const Lane = memo(function Lane({ st, l, ppf, m, toggle }: { st: Studio; l: LaneBox; ppf: number; m: VideoManifest; toggle: (id: TrackId) => void }) {
  const sel = use(st, (s) => s.sel), notes = use(st, (s) => s.notes), locks = use(st, (s) => s.locks), h = l.rows > 1 ? MANY - 1 : ONE;
  return (
    <div className="relative flex border-t border-zinc-800/70" style={{ height: l.h }}>
      <LaneLabel name={l.label} id={l.id} more={l.all - l.rows} open={l.rows > (SHOWN[l.id] ?? 2)} toggle={() => toggle(l.id)} />
      <div data-lane={l.id} className="relative" style={{ width: m.frames * ppf }}>
        {l.cs.map((c) => <Clip key={c.id} st={st} c={c} top={2 + (l.row.get(c.id) ?? 0) * MANY} h={h} ppf={ppf} fps={m.fps} on={sel.includes(c.id)} note={notes.find((n) => n.targets.includes(c.id) && !["accepted", "closed", "parked"].includes(n.status))?.status} lock={locks.find((x) => x.target === c.id)} />)}
        {locks.filter((x) => !x.target && (x.kind === "audio") === ["voice", "music", "sfx"].includes(l.id)).map((x) => <span key={x.id} className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-emerald-400" style={{ left: x.f0 * ppf, width: (x.f1 - x.f0) * ppf }} />)}
        {l.id === "music" && <Wave st={st} w={m.frames * ppf} h={ONE} />}
      </div>
    </div>
  );
});
const Clip = memo(function Clip({ st, c, top, h, ppf, fps, on, note, lock }: { st: Studio; c: Component; top: number; h: number; ppf: number; fps: number; on: boolean; note?: Note["status"]; lock?: LockT }) {
  const sfx = c.kind === "sfx", w = Math.max(sfx ? 9 : 3, (c.f1 - c.f0) * ppf - 1), text = c.kind === "voice" ? `${c.line} ${labelOf(c)}` : labelOf(c), room = w - 8 - (note ? 12 : 0) - (lock ? 12 : 0);
  // a caption shows its text when it fits, or cut when there is fair room; the lane label always shows the one at the playhead
  const fits = sfx ? false : c.kind === "caption" ? text.length * 5.7 <= room + 3 || room > 34 : room > 14;
  return (
    <Tip text={<span>{nameOf(c)} <span className="num opacity-60">{spanText(c.f0, c.f1, fps)}</span></span>}>
      <div data-clip={c.id} data-f0={c.f0} data-f1={c.f1} role="button" aria-label={`${nameOf(c)}, ${tc(c.f0, fps)}`} aria-pressed={on} className={cn("absolute flex items-center overflow-hidden text-2xs leading-none whitespace-nowrap", LOOK[c.track], sfx ? "bg-transparent" : "pl-1", on && "z-10 ring-2 ring-sky-400")} style={{ left: c.f0 * ppf - (sfx ? 3 : 0), width: w, top, height: h }}>
        {sfx ? <span className={cn("mx-auto h-3 w-[3px] rounded-full bg-[#f9c74f]", on && "bg-white")} /> : fits && <span className={cn("min-w-0 flex-1", "truncate")}>{text}</span>}
        {(note || lock) && !sfx && <span className="ml-auto flex shrink-0 items-center pr-0.5">{lock && <span className="rounded-full bg-zinc-900/80 p-0.5"><Lock aria-label="Locked" className="size-2.5 text-emerald-400" /></span>}{note && <span className="rounded-full bg-zinc-900/80 p-px"><StatusIcon s={note} className="size-3" /></span>}</span>}
      </div>
    </Tip>
  );
});
/** Loudness of the whole mix, drawn behind the music clip label. */
function Wave({ st, w, h }: { st: Studio; w: number; h: number }) {
  const id = use(st, (s) => s.id), view = use(st, (s) => s.view), [pk, set] = useState<number[]>([]), c = useRef<HTMLCanvasElement>(null);
  useEffect(() => { let on = true; fetch(mediaUrl(id, view, "peaks.json")).then((r) => (r.ok ? r.json() : null)).then((d) => { const a = Array.isArray(d) ? d : d?.peaks; if (on && Array.isArray(a)) set(a); }).catch(() => {}); return () => { on = false; }; }, [id, view]);
  useEffect(() => { const el = c.current; if (!el || !pk.length) return; const W = Math.min(8000, Math.round(w)); el.width = W; el.height = h; const g = el.getContext("2d")!; g.fillStyle = "rgba(167,243,208,.35)"; for (let x = 0; x < W; x += 2) { const a = Math.floor((x / W) * pk.length), b = Math.max(a + 1, Math.floor(((x + 2) / W) * pk.length)); let v = 0; for (let i = a; i < b; i++) v = Math.max(v, pk[i] ?? 0); const y = Math.max(1, v * (h - 2)); g.fillRect(x, h - y, 1.4, y); } }, [pk, w, h]);
  return pk.length ? <canvas ref={c} aria-hidden className="pointer-events-none absolute top-0.5 left-0" style={{ width: w, height: h }} /> : null;
}
