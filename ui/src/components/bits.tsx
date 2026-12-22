import { useEffect, useState, type ReactNode } from "react";
import { Check, ChevronRight, CircleDashed, CircleDot, CircleHelp, FileText, Lightbulb, LoaderCircle, Lock, Minus, ScrollText, Send, Sparkles, X } from "lucide-react";
import type { How, NoteStatus, Val } from "@shared/types";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HOW } from "@/lib/util";
import { cn } from "@/lib/utils";

/** A video that the Studio cannot build again: watch it, note it, copy the notes. */
export const VIEW_ONLY = "The Studio cannot rebuild this video yet. You can watch it and write notes, but not change it here.";
export function ViewOnly({ className }: { className?: string }) { return <span data-viewonly title={VIEW_ONLY} className={"inline-flex shrink-0 items-center gap-1 rounded-md bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-300 " + (className ?? "")}>View only</span>; }
export const Tip = ({ text, children, side = "top" }: { text: ReactNode; children: ReactNode; side?: "top" | "bottom" | "left" | "right" }) => (<Tooltip><TooltipTrigger asChild>{children}</TooltipTrigger><TooltipContent side={side} sideOffset={6}>{text}</TooltipContent></Tooltip>);
export const Kbd = ({ children, className }: { children: ReactNode; className?: string }) => <kbd className={cn("num inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-sm border border-zinc-700 bg-zinc-800/80 px-1 text-2xs text-zinc-300", className)}>{children}</kbd>;

const HOW_ICON = { file: FileText, ai: Sparkles, logged: ScrollText, missing: Minus } as const;
/** The small mark that says where a value came from. */
export function HowMark({ how, src }: { how: How; src?: Val["src"] }) {
  const I = HOW_ICON[how];
  return <Tip text={<span>{HOW[how][0].toUpperCase() + HOW[how].slice(1)}{src ? <span className="num opacity-70"> {src.path.split("/").slice(-2).join("/")}{src.line ? `:${src.line}` : ""}</span> : null}</span>}><span data-how={how} tabIndex={0} aria-label={HOW[how]} className={cn("inline-flex size-4 shrink-0 items-center justify-center rounded-sm", how === "ai" ? "text-violet-400" : "text-zinc-500")}><I className="size-3" /></span></Tip>;
}
const show = (v: unknown): string => (typeof v === "number" ? String(Math.round(v * 1000) / 1000) : typeof v === "boolean" ? (v ? "yes" : "no") : Array.isArray(v) ? v.map(show).join(", ") : v && typeof v === "object" ? Object.entries(v).map(([k, x]) => `${k} ${show(x)}`).join(" · ") : String(v));
export function Value({ val, className }: { val: Val<any>; className?: string }) {
  if (val.v === null || val.v === undefined) return <span className={cn("text-zinc-500 italic", className)}>not recorded</span>;
  const s = show(val.v); return <span className={cn("min-w-0 break-words", className)}>{/^#[0-9a-f]{6}$/i.test(s) && <span className="mr-1.5 inline-block size-3 rounded-sm border border-zinc-600 align-[-1px]" style={{ background: s }} />}{s}</span>;
}
export function Section({ title, right, open = true, children, id }: { title: string; right?: ReactNode; open?: boolean; children: ReactNode; id?: string }) {
  const [on, set] = useState(open);
  return (
    <section data-section={id} className="border-t border-zinc-800/80 first:border-t-0">
      <div className="flex h-9 items-center gap-2"><button aria-expanded={on} onClick={() => set(!on)} className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left text-xs font-medium text-zinc-400 hover:text-zinc-200"><ChevronRight className={cn("size-3.5 transition-transform", on && "rotate-90")} />{title}</button>{right}</div>
      {on && <div className="pb-4">{children}</div>}
    </section>
  );
}
export const STATUS: Record<NoteStatus | "locked", { word: string; icon: typeof Check; tone: string }> = {
  draft: { word: "Not sent", icon: CircleDot, tone: "text-rose-400" }, queued: { word: "Waiting", icon: CircleDashed, tone: "text-zinc-400" }, working: { word: "Working", icon: LoaderCircle, tone: "text-violet-400" },
  ready: { word: "Ready to compare", icon: Send, tone: "text-sky-400" }, accepted: { word: "Accepted", icon: Check, tone: "text-emerald-400" }, rejected: { word: "Rejected", icon: X, tone: "text-rose-400" }, failed: { word: "Failed", icon: X, tone: "text-rose-400" },
  parked: { word: "Idea", icon: Lightbulb, tone: "text-amber-300" }, closed: { word: "Closed", icon: Check, tone: "text-zinc-500" }, locked: { word: "Locked", icon: Lock, tone: "text-emerald-400" },
};
export function StatusIcon({ s, className }: { s: keyof typeof STATUS; className?: string }) { const x = STATUS[s] ?? { word: s, icon: CircleHelp, tone: "text-zinc-400" }; return <x.icon aria-label={x.word} className={cn("size-3.5 shrink-0", x.tone, s === "working" && "animate-spin motion-reduce:animate-none", className)} />; }
export const Empty = ({ children, className }: { children: ReactNode; className?: string }) => <p className={cn("rounded-lg border border-dashed border-zinc-800 px-3 py-4 text-sm text-zinc-400", className)}>{children}</p>;
export const Skel = ({ rows = 3 }: { rows?: number }) => <div aria-label="Loading" role="status" className="space-y-2 py-1">{Array.from({ length: rows }, (_, i) => <div key={i} className="h-4 animate-pulse rounded-sm bg-zinc-800" style={{ width: `${88 - i * 17}%` }} />)}</div>;
export function useMedia(q: string) { const [m, set] = useState(() => matchMedia(q).matches); useEffect(() => { const x = matchMedia(q), f = () => set(x.matches); x.addEventListener("change", f); return () => x.removeEventListener("change", f); }, [q]); return m; }
/**
 * Chrome opens at most 6 HTTP/1.1 connections to one server, and each streaming video can hold two of them for as long as it is open.
 * The live stream plus Compare would then block the buttons. On plain http (this computer) the small proxy is loaded whole, which also makes seeks instant.
 * On https (the phone, HTTP/2) there is no such limit, so the video streams.
 */
export function useVideoSrc(url: string, onBad?: () => void): string | undefined {
  const whole = location.protocol === "http:", [src, set] = useState<{ url: string; blob: string } | null>(null);
  useEffect(() => {
    if (!whole) return; const ac = new AbortController(); let made = "";
    fetch(url, { signal: ac.signal }).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.blob(); }).then((b) => { if (ac.signal.aborted) return; made = URL.createObjectURL(b); set({ url, blob: made }); }).catch(() => { if (!ac.signal.aborted) onBad?.(); });
    return () => { ac.abort(); if (made) URL.revokeObjectURL(made); };
  }, [url, whole]); // eslint-disable-line
  return whole ? (src?.url === url ? src.blob : undefined) : url;
}
/** Re-render each second while something runs. */
export function useTick(on: boolean) { const [, set] = useState(0); useEffect(() => { if (!on) return; const t = setInterval(() => set((x) => x + 1), 1000); return () => clearInterval(t); }, [on]); }
