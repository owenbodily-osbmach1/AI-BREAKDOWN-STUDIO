import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Maximize, Pause, Play, Repeat2, Volume2, VolumeX } from "lucide-react";
import type { Note } from "@shared/types";
import { mediaUrl } from "@/lib/api";
import { usePlaying, type Player } from "@/lib/player";
import { use, type Studio } from "@/lib/store";
import { tc } from "@/lib/util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Tip, useVideoSrc } from "./bits";

/** The video with the drawing layer. Boxes are kept in video pixels. `touch`: tap plays, a swipe moves 1 s. */
export function Stage({ st, touch }: { st: Studio; touch?: boolean }) {
  const m = use(st, (s) => s.m)!, view = use(st, (s) => s.view), box = use(st, (s) => s.draft?.box), boxed = use(st, (s) => s.notes.find((n) => n.id === s.openNote && n.box)), playing = usePlaying(st.player);
  const p = st.player, wrap = useRef<HTMLDivElement>(null), [drag, setDrag] = useState<Note["box"] | null>(null), [bad, setBad] = useState(0), from = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
  useEffect(() => { setBad(0); }, [view]);
  const file = bad === 0 ? "proxy.mp4" : "final.mp4", url = mediaUrl(m.id, view, file), src = useVideoSrc(url, () => setBad((x) => x + 1));
  const ref = useCallback((el: HTMLVideoElement | null) => p.attach(el), [p]);
  const resume = useRef(false);
  useEffect(() => p.onPlay(() => { if (p.el) resume.current = p.playing; }), [p]);
  const at = (e: React.PointerEvent) => { const r = wrap.current!.getBoundingClientRect(); return { x: Math.max(0, Math.min(m.w, ((e.clientX - r.left) / r.width) * m.w)), y: Math.max(0, Math.min(m.h, ((e.clientY - r.top) / r.height) * m.h)) }; };
  const down = (e: React.PointerEvent) => { if (e.button) return; from.current = { ...at(e), cx: e.clientX, cy: e.clientY }; e.currentTarget.setPointerCapture(e.pointerId); };
  const move = (e: React.PointerEvent) => { const f = from.current; if (!f || touch || Math.hypot(e.clientX - f.cx, e.clientY - f.cy) < 6) return; if (p.playing) p.pause(); const q = at(e); setDrag({ x: Math.round(Math.min(f.x, q.x)), y: Math.round(Math.min(f.y, q.y)), w: Math.round(Math.abs(q.x - f.x)), h: Math.round(Math.abs(q.y - f.y)) }); };
  const up = (e: React.PointerEvent) => {
    const f = from.current; from.current = null; if (!f) return; const dx = e.clientX - f.cx;
    if (touch && Math.abs(dx) > 40) { p.seek(p.pos + (dx > 0 ? -1 : 1) * p.fps); return; }
    if (drag && drag.w > 8 && drag.h > 8) st.openDraft({ box: drag }); else if (!drag) { if (!st.s.draft) p.toggle(); } setDrag(null);
  };
  const b = drag ?? box ?? (!playing && boxed && boxed.version === view ? boxed.box : undefined);
  return (
    <div ref={wrap} data-stage onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { from.current = null; setDrag(null); }} className={cn("relative size-full touch-pan-y overflow-hidden rounded-xl bg-black select-none", !playing && !touch && "cursor-crosshair")}>
      {bad < 2 && !src && <div role="status" aria-label="Loading the video" className="size-full animate-pulse bg-zinc-900" />}
      {bad < 2 ? src && <video ref={ref} key={src} src={src} poster={mediaUrl(m.id, view, "poster.jpg")} playsInline preload="auto" onError={() => setBad((x) => x + 1)} onLoadedData={() => { if (resume.current) p.play(); }} className="size-full object-contain" /> : <div role="alert" className="flex size-full items-center justify-center p-6 text-center text-sm text-zinc-400">The video file for {view} cannot be opened.</div>}
      {b && <div data-box className="pointer-events-none absolute rounded-sm border-2 border-yellow-400 shadow-[0_0_0_1px_rgba(0,0,0,.6),inset_0_0_0_1px_rgba(0,0,0,.4)]" style={{ left: `${(b.x / m.w) * 100}%`, top: `${(b.y / m.h) * 100}%`, width: `${(b.w / m.w) * 100}%`, height: `${(b.h / m.h) * 100}%` }} />}
      {!m.versions.find((v) => v.id === view)?.current && <span className="absolute top-2 left-2 rounded-md bg-black/70 px-2 py-1 text-xs text-amber-300">You see {view}, an other version</span>}
    </div>
  );
}

/** Time text that is written straight to the DOM on each frame. */
export function Clock({ p, className }: { p: Player; className?: string }) {
  const r = useRef<HTMLSpanElement>(null), f = useRef<HTMLSpanElement>(null);
  useEffect(() => { const w = (n: number) => { if (r.current) r.current.textContent = tc(n, p.fps); if (f.current) f.current.textContent = `frame ${n}`; }; w(p.pos); return p.on(w); }, [p]);
  return <span className={cn("num relative whitespace-nowrap", className)}><span ref={r} data-clock /> <span className="text-zinc-500">/ {tc(p.frames, p.fps)}</span><span ref={f} data-frame className="sr-only" /></span>;
}
const SPEEDS = [1, 1.5, 2, 0.5, 0.25];
export function Transport({ st, mini }: { st: Studio; mini?: boolean }) {
  const p = st.player, playing = usePlaying(p), [speed, setSpeed] = useState(1), [mute, setMute] = useState(false), view = use(st, (s) => s.view);
  useEffect(() => { if (p.el) { p.el.playbackRate = speed; p.el.muted = mute; } }, [p, speed, mute, view]);
  return (
    <div className="flex h-9 items-center gap-0.5">
      <Tip text="One frame back (Shift ←)"><Button variant="ghost" size="icon-sm" aria-label="One frame back" onClick={() => { p.pause(); p.seek(p.pos - 1); }}><ChevronLeft /></Button></Tip>
      <Tip text="Play or pause (Space)"><Button variant="ghost" size="icon" aria-label={playing ? "Pause" : "Play"} onClick={p.toggle}>{playing ? <Pause className="fill-current" /> : <Play className="fill-current" />}</Button></Tip>
      <Tip text="One frame on (Shift →)"><Button variant="ghost" size="icon-sm" aria-label="One frame forward" onClick={() => { p.pause(); p.seek(p.pos + 1); }}><ChevronRight /></Button></Tip>
      {!mini && <>
        <Clock p={p} className="ml-1 text-xs" /><span className="flex-1" />
        <Tip text="Speed"><Button variant="ghost" size="sm" className="num w-10 px-0 text-xs text-zinc-400" aria-label={`Speed ${speed}`} onClick={() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])}>{speed}×</Button></Tip>
        <Tip text={mute ? "Sound on" : "Sound off"}><Button variant="ghost" size="icon-sm" className="text-zinc-400" aria-label={mute ? "Sound on" : "Sound off"} onClick={() => setMute(!mute)}>{mute ? <VolumeX /> : <Volume2 />}</Button></Tip>
        <Flip st={st} />
        <Tip text="Full screen"><Button variant="ghost" size="icon-sm" className="text-zinc-400" aria-label="Full screen" onClick={() => void p.el?.requestFullscreen?.()}><Maximize /></Button></Tip>
      </>}
    </div>
  );
}
/** Flip the picture between this version and the one before it. */
export function flip(st: Studio) { const { m, view } = st.s; if (!m) return; const cur = m.versions.find((v) => v.current) ?? m.versions.at(-1)!, prev = cur.parent ?? m.versions.filter((v) => v.n < cur.n).at(-1)?.id; if (prev) st.set({ view: view === cur.id ? prev : cur.id }); }
const Flip = ({ st }: { st: Studio }) => { const n = use(st, (s) => s.m?.versions.length ?? 0); return n > 1 ? <Tip text="Show the version before (`)"><Button variant="ghost" size="icon-sm" className="text-zinc-400" aria-label="Show the version before" onClick={() => flip(st)}><Repeat2 /></Button></Tip> : null; };
