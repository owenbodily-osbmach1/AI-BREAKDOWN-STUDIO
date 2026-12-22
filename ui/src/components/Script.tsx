import { memo, useEffect, useMemo, useRef } from "react";
import { Lock } from "lucide-react";
import type { ScriptLine } from "@shared/types";
import { useFrame } from "@/lib/player";
import { use, type Studio } from "@/lib/store";
import { clip, lineAt, ts, voiceOf, wordDiff, wordFrames } from "@/lib/util";
import { cn } from "@/lib/utils";
import { Tip } from "./bits";

/** The master script. The current line comes from React; the current word is toggled in the frame callback. */
export function Script({ st }: { st: Studio }) {
  const m = use(st, (s) => s.m)!, notes = use(st, (s) => s.notes), locks = use(st, (s) => s.locks), sel = use(st, (s) => s.sel), cur = useFrame(st.player, (f) => lineAt(m, f)), root = useRef<HTMLOListElement>(null);
  const hasApproved = m.script.some((l) => l.approved), changed = useMemo(() => m.script.filter((l) => l.approved && l.approved !== l.spoken && wordDiff(l.approved, l.spoken).a.concat(wordDiff(l.approved, l.spoken).b).some((w) => !w.same)).length, [m]);
  useEffect(() => { const el = root.current?.children[cur] as HTMLElement | undefined, box = root.current?.parentElement; if (!el || !box) return; const a = el.offsetTop - box.offsetTop, b = a + el.offsetHeight; if (a < box.scrollTop + 8 || b > box.scrollTop + box.clientHeight - 8) box.scrollTo({ top: a - box.clientHeight / 3, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }, [cur]);
  useEffect(() => {
    const starts = m.script.map((l) => wordFrames(l, m.fps)); let on: Element | null = null;
    const light = (f: number) => { const i = lineAt(m, f); let el: Element | null = null; if (i >= 0 && f < m.script[i].f1 + 3) { const w = starts[i]; let k = -1; for (let q = 0; q < w.length && w[q] <= f + 0.5; q++) k = q; if (k >= 0) el = root.current?.querySelector(`[data-word="${i}-${k}"]`) ?? null; } if (el !== on) { on?.removeAttribute("data-on"); el?.setAttribute("data-on", ""); on = el; } };
    light(st.player.pos); return st.player.on(light);
  }, [m, st]);
  return (
    <section aria-label="Script" className="flex min-h-0 flex-col border-r bg-card">
      <header className="flex h-9 shrink-0 items-center justify-between px-3 text-xs text-zinc-400"><h2 className="font-medium text-zinc-300">Script</h2><span>{!hasApproved ? "" : changed ? `${changed} of ${m.script.length} lines differ from the approved script` : "Same as the approved script"}</span></header>
      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {m.script.length === 0 && <p className="px-3 text-sm text-zinc-400">No script was found for this video.</p>}
        <ol ref={root}>{m.script.map((l, i) => { const id = voiceOf(m, l.n)?.id; return <Line key={l.n} st={st} l={l} i={i} fps={m.fps} on={i === cur} selected={!!id && sel.includes(id)} open={!!id && notes.some((n) => n.targets.includes(id) && ["draft", "rejected", "failed"].includes(n.status))} locked={!!id && locks.some((x) => x.target === id)} />; })}</ol>
      </div>
    </section>
  );
}
/** Join neighbours that are both the same, or both different, so one change reads as one mark. */
const runs = (ws: { w: string; same: boolean }[]) => { const out: { w: string; same: boolean; k: number }[][] = []; ws.forEach((w, k) => { const l = out.at(-1); if (l && l[0].same === w.same) l.push({ ...w, k }); else out.push([{ ...w, k }]); }); return out; };
const Line = memo(function Line({ st, l, i, fps, on, selected, open, locked }: { st: Studio; l: ScriptLine; i: number; fps: number; on: boolean; selected: boolean; open: boolean; locked: boolean }) {
  const d = useMemo(() => wordDiff(l.approved ?? l.spoken, l.spoken), [l]), differs = !!l.approved && (d.a.some((w) => !w.same) || d.b.some((w) => !w.same)), starts = useMemo(() => wordFrames(l, fps), [l, fps]);
  const pick = (e: React.MouseEvent) => { const v = voiceOf(st.s.m!, l.n); if (v) st.select(v.id, e.shiftKey); if (!st.s.draft) st.player.seek(l.f0); };
  return (
    <li data-line={l.n} data-current={on || undefined} aria-current={on || undefined} className={cn("relative border-l-[3px] border-transparent", on && "border-sky-400 bg-zinc-800/50", selected && "bg-sky-400/10")}>
      <div className="grid cursor-pointer grid-cols-[42px_1fr_14px] gap-x-1 py-1.5 pr-2 pl-2" onClick={pick}>
        <button aria-label={`Go to line ${l.n}`} className="num h-fit pt-[3px] text-left text-2xs text-zinc-500">{ts(l.f0, fps)}</button>
        <div className={cn("text-base leading-[1.5]", on ? "text-zinc-50" : "text-zinc-300")}>
          <p>{runs(d.b).map((r) => <span key={r[0].k}><span className={cn(!r[0].same && differs && "underline decoration-amber-400/80 decoration-1 underline-offset-4")}>{r.map((w, q) => <span key={w.k}>{q > 0 && " "}<span data-word={`${i}-${w.k}`} onDoubleClick={(e) => { e.stopPropagation(); st.player.seek(Math.ceil(starts[w.k])); }}>{w.w}</span></span>)}</span> </span>)}</p>
          {differs && <p data-approved className="mt-1 text-sm text-zinc-400"><span className="mr-1.5 text-2xs font-medium text-zinc-500">Approved</span>{runs(d.a).map((r) => <span key={r[0].k}><span className={cn(!r[0].same && "text-amber-200")}>{r.map((w) => w.w).join(" ")}</span> </span>)}</p>}
          {on && <OnScreen st={st} />}
        </div>
        <span className="flex flex-col items-center gap-1.5 pt-1.5">{open && <Tip text="Open note"><span className="size-2 rounded-full bg-rose-500" aria-label="Open note" /></Tip>}{locked && <Lock aria-label="Locked" className="size-3 text-emerald-400" />}</span>
      </div>
    </li>
  );
});
function OnScreen({ st }: { st: Studio }) {
  const m = use(st, (s) => s.m)!, t = useFrame(st.player, (f) => m.components.filter((c) => c.kind === "graphic" && f >= c.f0 && f < c.f1).map((c) => (c.text ?? c.label).replace(/\s+/g, " ")).join(" · "));
  return t ? <p className="mt-1 text-xs text-zinc-400"><span className="text-zinc-500">On screen: </span>{clip(t, 90)}</p> : null;
}
