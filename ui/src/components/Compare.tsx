import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, LoaderCircle, Pause, Play, TriangleAlert, Volume2, X } from "lucide-react";
import type { Change, Job } from "@shared/types";
import { mates } from "@shared/units";
import { mediaUrl } from "@/lib/api";
import { Player, usePlaying } from "@/lib/player";
import { use, type CompareView, type Studio } from "@/lib/store";
import { spanText, targetText } from "@/lib/util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Kbd, useMedia, useVideoSrc } from "./bits";
import { Clock } from "./Stage";

/** Two videos on the same frame. A is the clock; B follows and is corrected when it drifts by more than one frame. */
export function Compare({ st, view }: { st: Studio; view: CompareView }) {
  const m = use(st, (s) => s.m)!, notes = use(st, (s) => s.notes), job = use(st, (s) => s.jobs.find((j) => j.id === view.jobId)), phone = useMedia("(max-width: 699px)");
  const [a, b] = useMemo(() => [view.a, view.b].map((id) => { const p = new Player(); p.fps = m.fps; p.frames = m.versions.find((v) => v.id === id)?.frames ?? m.frames; return p; }), [view.a, view.b]); // eslint-disable-line
  const srcs = { a: useVideoSrc(mediaUrl(m.id, view.a, "proxy.mp4")), b: useVideoSrc(mediaUrl(m.id, view.b, "proxy.mp4")) }, loaded = !!srcs.a && !!srcs.b;
  // red first, then amber, then what they asked for
  const changes = useMemo(() => [...(job?.changes ?? [])].sort((x, y) => rank(x) - rank(y) || x.f0 - y.f0), [job?.changes]);
  const left = changes.filter((c) => !c.decision), [at, setAt] = useState<string | null>(null), cur = changes.find((c) => c.id === at) ?? left[0] ?? changes[0], idx = cur ? changes.indexOf(cur) : -1;
  const [side, setSide] = useState<"a" | "b">("b"), [why, setWhy] = useState<string | null>(null), [busy, setBusy] = useState(false), playing = usePlaying(a), root = useRef<HTMLDivElement>(null), refA = useCallback((e: HTMLVideoElement | null) => a.attach(e), [a]), refB = useCallback((e: HTMLVideoElement | null) => b.attach(e), [b]);
  const starting = useRef<ReturnType<typeof setInterval>>(undefined); useEffect(() => () => clearInterval(starting.current), []);
  const [wait, setWait] = useState(false); // both videos are getting ready, or A waits for B: say so, so a still picture does not look broken
  const seek = useCallback((f: number) => { a.seek(f); b.seek(f); }, [a, b]), play = useCallback(() => {
    // Start both only when both can play at that frame: on the first open B was still loading, and A ran on while B stood still (up to a second apart)
    b.seek(a.pos); clearInterval(starting.current); setWait(true); const ahead = (e: HTMLVideoElement) => { for (let i = 0; i < e.buffered.length; i++) if (e.buffered.start(i) <= e.currentTime + 0.05 && e.buffered.end(i) >= Math.min(e.duration - 0.1, e.currentTime + 2)) return true; return false; }, ok = (p: Player) => !!p.el && !p.el.seeking && p.el.readyState >= 3 && (p.el.readyState >= 4 || ahead(p.el)), go = () => { clearInterval(starting.current); lead(); };
    // B starts first, and A follows when B's clock really moves: a new video element can take a second to show its first moving frame, and A must not run ahead meanwhile
    const lead = () => { if (!b.el) { a.play(); setWait(false); return; } const t0 = b.el.currentTime; b.play(); let n = 0; starting.current = setInterval(() => { if (!b.el || b.el.currentTime > t0 + 0.01 || ++n > 80) { clearInterval(starting.current); a.play(); setWait(false); } }, 20); };
    if (ok(a) && ok(b)) go(); else { let n = 0; starting.current = setInterval(() => { if ((ok(a) && ok(b)) || ++n > 60) go(); }, 50); }
  }, [a, b]), pause = useCallback(() => { clearInterval(starting.current); setWait(false); const f = a.pause(); b.pause(); b.seek(f); }, [a, b]);
  // A small drift is closed by a slightly faster or slower B. A seek on each frame of drift made B stall (old frame on screen, broken sound), so it drifted again.
  useEffect(() => { let last = a.pos, hard = 0, held = 0, lastB = -1; const rate = (r: number) => { if (b.el && b.el.playbackRate !== r) b.el.playbackRate = r; }, aRate = () => held || (a.el?.playbackRate ?? 1);
    // B can freeze for a second while it is not seeking (a busy machine, just after a new version is made), or run a little slow. A then waits at rate 0 until B has caught up, so both stay on the same frame.
    const release = () => { if (!held || !a.el) return; const r = held; held = 0; a.el.playbackRate = r; }; // A was waiting at its frame: no seek, it just goes on
    // checked every 40 ms: B stands still while A moves on, so A waits before the gap is more than about a frame
    let lastA = -1; const watch = setInterval(() => { const ae = a.el, be = b.el; if (!ae || !be || !a.playing || be.paused || be.seeking) { release(); lastB = lastA = -1; return; }
      const bt = be.currentTime, at = ae.currentTime; if (held) { if (bt >= at - 0.3 / m.fps) release(); } else if ((bt === lastB && at > lastA && lastA >= 0 && at - bt > 0.5 / m.fps) || at - bt > 2 / m.fps) { /* B stands still, or B is slow and 2 frames behind */ held = ae.playbackRate || 1; ae.playbackRate = 0; } lastB = bt; lastA = at; }, 40);
    const off = a.on((f) => {
      if (!a.playing) { rate(aRate()); if (b.pos !== f && !b.playing) b.seek(f); }
      else if (!held) { const r = aRate(); if (f < last) { rate(r); b.seek(f); } else if (a.el && b.el && !b.el.seeking) { const d = (a.el.currentTime - b.el.currentTime) * m.fps; if (Math.abs(d) > 4 && performance.now() - hard > 1000) { hard = performance.now(); rate(r); b.el.currentTime = a.el.currentTime; } else rate(Math.abs(d) < 0.3 ? r : r * (1 + Math.max(-0.08, Math.min(0.08, d * 0.04)))); } if (!b.playing) b.play(); }
      last = f; }); return () => { clearInterval(watch); release(); off(); }; }, [a, b]); // eslint-disable-line
  useEffect(() => { if (a.el) a.el.muted = side !== "a"; if (b.el) b.el.muted = side !== "b"; }, [a, b, side, loaded]);
  useEffect(() => { if (!loaded) return; if (!cur) { a.loop = null; return; } a.loop = [Math.max(0, cur.f0 - m.fps), Math.min(a.frames - 1, b.frames - 1, cur.f1 + m.fps)]; seek(a.loop[0]); const t = setTimeout(play, 150); return () => clearTimeout(t); }, [cur?.id, a, b, loaded]); // eslint-disable-line
  useEffect(() => { root.current?.focus(); }, []);
  const close = useCallback(() => { a.pause(); b.pause(); st.set({ compare: null }); }, [a, b, st]);
  // Back (browser, phone, mouse) closes Compare and stays on the video: Compare has its own history entry
  useEffect(() => { let popped = false; history.pushState({ ...(history.state ?? {}), compare: true }, ""); const pop = () => { popped = true; a.pause(); b.pause(); st.set({ compare: null }); }; addEventListener("popstate", pop);
    return () => { removeEventListener("popstate", pop); if (!popped && history.state?.compare) history.back(); }; }, []); // eslint-disable-line
  const sending = useRef(false); // a ref, not state: a double click comes before the next render
  const after = (j: Job | null) => { sending.current = false; setWhy(null); setBusy(false); if (!j) return; const next = [...j.changes].sort((x, y) => rank(x) - rank(y) || x.f0 - y.f0).find((c) => !c.decision); if (next) setAt(next.id); else pause(); root.current?.focus(); };
  const decide = async (c: Change, accept: boolean, reason?: string) => { if (busy || sending.current || !job) return; sending.current = true; setBusy(true); after(await st.jobAct(job.id, "decide", { changeId: c.id, accept, ...(reason?.trim() ? { reason: reason.trim() } : {}) })); };
  const all = async () => { if (!job || sending.current) return; sending.current = true; setBusy(true); after(await st.jobAct(job.id, "decide", { all: true, accept: true })); };
  const group = job && cur ? mates(job, cur) : [], each = group.length > 1 ? ` all ${group.length}` : ""; // what one press decides
  const cur0 = m.versions.find((v) => v.current)?.id, yes = changes.filter((c) => c.decision === "accepted").length;
  // a mixed answer builds a new version first: say so, and name the version only when it is the current one
  const mixed = yes < changes.length, outcome = !yes ? `Nothing changed: ${view.a} stays the current version.` : job?.state === "accepted" && job.result && cur0 === job.result ? `${job.result} is now the current version${mixed ? ", with only the changes you accepted" : ""}.` : mixed ? "A new version with only the changes you accepted is being built…" : job?.state === "accepted" && job.result ? `Making ${job.result} the current version…` : "Saving your answers…";
  const flagged = left.some((c) => c.lockHit || !c.requested), done = !!job && changes.length > 0 && left.length === 0, ns = cur ? (cur.noteIds ?? (cur.noteId ? [cur.noteId] : [])).map((id) => notes.find((x) => x.id === id)).filter((x): x is NonNullable<typeof x> => !!x) : [], n = ns[0];
  const keys = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return; const k = e.key, hit = () => e.preventDefault();
    if (k === "Escape") { hit(); close(); } else if (k === " ") { hit(); playing ? pause() : play(); } else if (k === "`") { hit(); setSide(side === "a" ? "b" : "a"); }
    else if (k === "Enter" && (e.target as HTMLElement).tagName !== "BUTTON") { hit(); if (done || !job) close(); else if (cur && !cur.decision) void decide(cur, true); } else if (k === "Backspace" && cur && !cur.decision) { hit(); setWhy(""); }
    else if (k === "ArrowLeft" || k === "ArrowRight") { hit(); pause(); seek(a.pos + (k === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 1 : m.fps)); } else if ((k === "ArrowDown" || k === "ArrowUp") && changes.length) { hit(); setAt(changes[(idx + (k === "ArrowDown" ? 1 : changes.length - 1)) % changes.length].id); }
  };
  const onKey = useRef(keys); onKey.current = keys;
  useEffect(() => { const f = (e: KeyboardEvent) => onKey.current(e); addEventListener("keydown", f); return () => removeEventListener("keydown", f); }, []);
  const vid = (s: "a" | "b") => { const id = view[s], on = side === s; return (
    <figure key={s} className={cn("relative min-h-0 min-w-0", phone ? cn("absolute inset-0 flex justify-center", !on && "invisible") : "flex h-full w-full flex-col items-center justify-center gap-1.5")}>
      <button aria-label={`Hear ${id}`} aria-pressed={on} onClick={() => setSide(s)} style={{ aspectRatio: m.w / m.h }} className={cn("relative min-h-0 max-w-full overflow-hidden rounded-xl bg-black", m.w > m.h ? "w-full self-center" : phone ? "h-full" : "flex-1", on && !phone && "ring-2 ring-sky-400")}>{srcs[s] && <video ref={s === "a" ? refA : refB} src={srcs[s]} playsInline preload="auto" muted={!on} className="size-full object-contain" />}{phone && <span className="absolute top-2 left-2 rounded-md bg-black/70 px-2 py-1 text-xs">{id} {s === "a" ? "now" : "new"}</span>}</button>
      {!phone && <figcaption className="flex items-center gap-1.5 text-xs text-zinc-300">{id} {s === "a" ? "(now)" : "(new)"}{on && <Volume2 aria-label="You hear this one" className="size-3.5 text-sky-400" />}</figcaption>}
    </figure>); };
  return (
    <div ref={root} tabIndex={-1} role="dialog" aria-modal aria-label={`Compare ${view.a} and ${view.b}`} data-compare className="fixed inset-0 z-40 flex flex-col bg-background outline-none">
      <header className="flex h-11 shrink-0 items-center gap-3 border-b px-3"><h2 className="text-sm font-medium">Compare {view.a} → {view.b}</h2><span className="text-xs text-zinc-400">{job && changes.length > 0 ? (done ? "All decided" : `${left.length} to decide`) : ""}</span><span className="flex-1" />{left.length > 1 && <Button variant="ghost" size="sm" disabled={flagged || busy} title={flagged ? "Look at the amber and red changes first" : undefined} onClick={() => void all()}>Accept all</Button>}<Button variant="ghost" size="icon-sm" aria-label="Close" onClick={close}><X /></Button></header>
      <div className={cn("min-h-0 flex-1", phone ? "flex flex-col gap-3 overflow-y-auto p-3" : "grid grid-cols-[minmax(0,1fr)_minmax(340px,400px)]")}>
        <div className={cn("flex min-h-0 flex-col", phone ? "shrink-0" : "p-4 pb-2")}>
          <div className={cn("min-h-0", phone ? "relative h-[52dvh]" : "grid flex-1 grid-cols-2 justify-items-center gap-4")}>{vid("a")}{vid("b")}</div>
          <div className="mt-2 flex items-center gap-2"><Button variant="ghost" size="icon" className={phone ? "size-11" : ""} aria-label={playing ? "Pause" : "Play"} onClick={playing ? pause : play}>{playing ? <Pause className="fill-current" /> : <Play className="fill-current" />}</Button><Clock p={a} className="text-xs" />{wait && <span data-starting role="status" className="flex items-center gap-1.5 text-xs text-zinc-400"><LoaderCircle className="size-3.5 animate-spin" />Getting both videos ready…</span>}<span className="flex-1" /><Button variant="outline" size="sm" className={phone ? "h-11 px-4" : ""} onClick={() => setSide(side === "a" ? "b" : "a")}>{phone ? `Show ${side === "a" ? view.b : view.a}` : "Hear the other one"}{!phone && <Kbd>`</Kbd>}</Button></div>
          <Strip changes={changes} cur={cur?.id} frames={Math.max(a.frames, b.frames)} p={a} pick={setAt} seek={(f) => { a.loop = null; pause(); seek(f); }} />
        </div>
        <aside className={cn("flex min-h-0 flex-col", !phone && "border-l bg-card p-4")}>
          {!job || !cur ? <div className="space-y-2 text-sm text-zinc-300"><p>{job ? "No change was reported between these versions." : "Watch both versions on the same frame."}</p><p className="text-zinc-400">Click a video to hear it.</p></div> : done ? <div data-done className="space-y-3"><p className="flex items-center gap-2 text-base"><Check className="size-4 text-emerald-400" />All changes are decided.</p><p data-outcome className="text-sm text-zinc-400">{changes.filter((c) => c.decision === "accepted").length} accepted, {changes.filter((c) => c.decision === "rejected").length} rejected. {outcome}</p><Button onClick={close}>Back to the video <Kbd className="border-sky-800/40 bg-sky-700/30 text-zinc-950">Enter</Kbd></Button></div> : <>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
              <p className="text-xs text-zinc-400">Change {idx + 1} of {changes.length} · {cur.kind === "audio" ? "sound" : "picture"} · <span className="num">{spanText(cur.f0, cur.f1, m.fps)}</span></p>
              {cur.lockHit && <p data-flag="lock" className="flex gap-2 rounded-md bg-rose-500/15 px-2.5 py-2 text-sm text-rose-200"><TriangleAlert className="mt-0.5 size-4 shrink-0" />This changed a part you locked.</p>}
              {!cur.requested && !cur.lockHit && <p data-flag="unrequested" className="flex gap-2 rounded-md bg-amber-400/15 px-2.5 py-2 text-sm text-amber-200"><TriangleAlert className="mt-0.5 size-4 shrink-0" />You did not ask for this change.</p>}
              <p className="text-base">{cur.summary}</p>
              {ns.length > 1 && <p data-together className="text-sm text-zinc-300">The AI could not make these {ns.length} notes apart, so they are one change. One answer counts for {ns.length === 2 ? "both notes" : `all ${ns.length} notes`}{group.length > 1 ? ` and all ${group.length} places it changed` : ""}.</p>}
              {ns.length < 2 && group.length > 1 && <p data-group className="text-sm text-zinc-400">{group.length} places changed together in {n ? "this note" : "this edit"}. One answer counts for all of them.</p>}
              {ns.map((x) => { const reply = x.replies.filter((r) => r.by === "ai").at(-1); return <div key={x.id} data-changenote={x.id} className="space-y-2">
                <div className="border-l-2 border-zinc-600 pl-2.5 text-sm"><p className="text-xs text-zinc-500">Your note on {targetText(m, x)}</p><p className="text-zinc-300">{x.text}</p></div>
                {reply && <div className="border-l-2 border-violet-400/70 pl-2.5 text-sm"><p className="text-xs text-zinc-500">The AI</p><p className="text-zinc-300">{reply.text}</p></div>}</div>; })}
              {cur.decision && <p className="text-sm text-zinc-400">You {cur.decision} this one.{cur.reason ? ` “${cur.reason}”` : ""}</p>}
            </div>
            {!cur.decision && <div className="pt-3">{why !== null ? <form onSubmit={(e) => { e.preventDefault(); void decide(cur, false, why); }} className="space-y-2"><input autoFocus aria-label="Reason" value={why} onChange={(e) => setWhy(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setWhy(null); root.current?.focus(); } }} placeholder="Why? (you can leave this empty)" className="h-10 w-full rounded-md border border-zinc-600 bg-transparent px-2.5 text-sm placeholder:text-zinc-500" /><div className="flex gap-2"><Button type="submit" variant="destructive" className="h-11 flex-1 sm:h-9" disabled={busy}>Reject{each || " it"}</Button><Button type="button" variant="ghost" className="h-11 sm:h-9" onClick={() => setWhy(null)}>Back</Button></div></form>
              : <div className="flex gap-2"><Button variant="outline" className="h-12 flex-1 sm:h-10" disabled={busy} onClick={() => setWhy("")}>Reject{each}{!phone && <Kbd>⌫</Kbd>}</Button><Button data-accept className="h-12 flex-1 sm:h-10" disabled={busy} onClick={() => void decide(cur, true)}>Accept{each}{!phone && <Kbd className="border-sky-800/40 bg-sky-700/30 text-zinc-950">Enter</Kbd>}</Button></div>}</div>}
          </>}
        </aside>
      </div>
    </div>
  );
}
const rank = (c: Change) => (c.lockHit ? 0 : !c.requested ? 1 : 2);
function Strip({ changes, cur, frames, p, pick, seek }: { changes: Change[]; cur?: string; frames: number; p: Player; pick: (id: string) => void; seek: (f: number) => void }) {
  const head = useRef<HTMLDivElement>(null); useEffect(() => { const f = (n: number) => { if (head.current) head.current.style.left = `${(n / frames) * 100}%`; }; f(p.pos); return p.on(f); }, [p, frames]);
  return <div className="relative mt-2 mb-1 h-7 shrink-0 rounded-md bg-zinc-900" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); seek(((e.clientX - r.left) / r.width) * frames); }}>{changes.map((c) => <button key={c.id} data-change={c.id} aria-label={c.summary} onClick={(e) => { e.stopPropagation(); pick(c.id); }} className={cn("absolute inset-y-1 min-w-2 rounded-sm", c.lockHit ? "bg-rose-500" : c.requested ? "bg-sky-500" : "bg-amber-400", c.decision && "opacity-40", c.id === cur && "ring-2 ring-white")} style={{ left: `${(c.f0 / frames) * 100}%`, width: `${((c.f1 - c.f0) / frames) * 100}%` }} />)}<div ref={head} className="pointer-events-none absolute inset-y-0 w-0.5 bg-white" /></div>;
}
