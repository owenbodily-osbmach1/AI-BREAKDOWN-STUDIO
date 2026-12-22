// Small pieces shared by the two Board views: the view switch, the far-away watch, one sound at a time, a file viewer, the full prompt.
import { useEffect, useRef, useState } from "react";
import { useViewport } from "@xyflow/react";
import { Copy, FileCode, Pause, Play } from "lucide-react";
import { toast } from "sonner";
import type { AiStepFull } from "@shared/types";
import type { RunsOn } from "@shared/made";
import { api, vurl } from "@/lib/api";
import { cn } from "@/lib/utils";

export type BoardView = "made" | "who" | "actions";
export const CANVAS = "#1d1d21", DOTS = "#3f3f46", LINE = "#8b8b96", FAINT = "#52525b";
/** Far away the boxes show only big titles. */
export const FAR = { fontSize: 26, lineHeight: 1.08, WebkitLineClamp: 3 } as const;
export const FAR_ZOOM = 0.62;
export const short = (p: string) => p.replace(/^.*\/videos\/[^/]+\/(?:tree|work)\/[^/]+\//, "").replace(/^\/home\/[^/]+\//, "~/");
export const fmt = (n: number) => n.toLocaleString("en-US");
const copy = (text: string, what = "Copied") => void navigator.clipboard.writeText(text).then(() => toast(what), () => toast.error("Copy did not work. Select the text by hand."));

/** "What was made" | "Who made it" | "AI actions". */
export function ViewSwitch({ view, set }: { view: BoardView; set: (v: BoardView) => void }) {
  const b = (v: BoardView, text: string) => <button type="button" role="radio" aria-checked={view === v} data-view={v} onClick={() => set(v)} className={cn("h-7 rounded-md px-3 text-sm transition-colors", view === v ? "bg-sky-400/20 font-medium text-sky-100" : "text-zinc-300 hover:text-zinc-50")}>{text}</button>;
  return <div role="radiogroup" aria-label="What the board shows" className="flex items-center rounded-lg border border-zinc-600 bg-zinc-800/95 p-0.5">{b("made", "What was made")}{b("who", "Who made it")}{b("actions", "AI actions")}</div>;
}

/** Tells the board when it is zoomed far out. */
export function FarWatch({ far, set }: { far: boolean; set: (v: boolean) => void }) {
  const { zoom } = useViewport(), f = zoom < FAR_ZOOM;
  useEffect(() => { if (f !== far) set(f); }, [f, far, set]);
  return null;
}

/** Only one sound plays at a time on the board: a sound that starts stops the others (the board's own players only). */
export function useOneSound(root: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const h = (e: Event) => { const t = e.target; if (!(t instanceof HTMLAudioElement) || !root.current?.contains(t)) return; for (const a of root.current.querySelectorAll("audio")) if (a !== t && !a.paused) a.pause(); };
    document.addEventListener("play", h, true); return () => document.removeEventListener("play", h, true);
  }, [root]);
}

/** A compact play button with its own (hidden) player. */
export function PlayButton({ src, label, className }: { src: string; label: string; className?: string }) {
  const ref = useRef<HTMLAudioElement>(null), [on, setOn] = useState(false);
  return <span className={cn("nodrag nopan inline-flex", className)}>
    <button type="button" data-play aria-label={on ? `Stop ${label}` : `Play ${label}`} title={on ? "Stop" : `Play ${label}`} onClick={(e) => { e.stopPropagation(); const a = ref.current!; if (a.paused) { a.currentTime = 0; void a.play().catch(() => toast.error("This sound can not be played.")); } else a.pause(); }}
      className={cn("grid size-8 place-items-center rounded-full border transition-colors", on ? "border-sky-300 bg-sky-400/25 text-sky-100" : "border-zinc-500 bg-zinc-800 text-zinc-100 hover:border-sky-300")}>{on ? <Pause className="size-4" /> : <Play className="size-4 translate-x-px" />}</button>
    <audio ref={ref} src={src} preload="none" onPlay={() => setOn(true)} onPause={() => setOn(false)} onEnded={() => setOn(false)} />
  </span>;
}

/** Where a program ran: "Local" in green, "Cloud" in grey, "By hand" or "Web" for files that no program made. Same look as WhereChip. */
export function RunsChip({ runs, className }: { runs: RunsOn; className?: string }) {
  const word = runs.place === "none" ? "By hand" : runs.place === "web" ? "Web" : runs.local ? "Local" : "Cloud";
  return <span data-where={runs.local ? "local" : "cloud"} title={runs.text} className={cn("inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-2xs font-medium", runs.local ? "bg-emerald-400/15 text-emerald-300" : runs.place === "cloud" ? "bg-indigo-500/20 text-indigo-200" : "bg-zinc-700/60 text-zinc-300", className)}>{word}</span>;
}

/** A file and line: a button that opens the file here (lines around it), and a copy button. */
export function FileLine({ vid, path, line }: { vid: string; path: string; line?: number }) {
  const [open, setOpen] = useState(false), where = `${path}${line ? `:${line}` : ""}`;
  return <div data-fileline={where}>
    <div className="flex items-center gap-1">
      <button type="button" data-openfile onClick={() => setOpen(!open)} aria-expanded={open} title={`Open ${where}`} className="num flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800/80 px-2 py-1 text-left text-xs text-sky-200 hover:border-sky-400/60"><FileCode className="size-3.5 shrink-0" /><span className="truncate">{short(path)}{line ? <span className="text-zinc-400">:{line}</span> : null}</span></button>
      <button type="button" aria-label="Copy the path" title="Copy the path" onClick={() => copy(where, "Path copied")} className="grid size-7 shrink-0 place-items-center rounded-md text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"><Copy className="size-3.5" /></button>
    </div>
    {open && <CodeView vid={vid} path={path} line={line} />}
  </div>;
}
function CodeView({ vid, path, line }: { vid: string; path: string; line?: number }) {
  const [text, set] = useState<string[] | null>(null), [err, setErr] = useState(""), at = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null), a = line ?? 1;
  useEffect(() => { let on = true; api<{ text: string }>(vurl(vid, `/file?path=${encodeURIComponent(path)}&line=${a}`)).then((r) => on && set(String(r.text ?? r).split("\n"))).catch((e) => on && setErr((e as Error).message)); return () => { on = false; }; }, [vid, path, a]);
  // bring the line into view inside the code box only (the side panel does not move)
  useEffect(() => { const b = box.current, l = at.current; if (b && l) b.scrollTop = l.offsetTop - b.clientHeight / 2; }, [text]);
  if (err) return <p className="mt-1 text-xs text-amber-200">This file can not be shown here ({err}). Copy the path and open it in your editor.</p>;
  if (!text) return <p className="mt-1 text-xs text-zinc-500">Loading the file…</p>;
  const from = Math.max(1, a - 8), to = Math.min(text.length, a + 30);
  return <div ref={box} data-code className="num relative mt-1 max-h-72 overflow-auto rounded-md bg-zinc-950 py-1.5 text-2xs leading-[1.55]">{text.slice(from - 1, to).map((x, i) => { const n = from + i; return <div key={n} ref={n === a ? at : undefined} className={cn("flex w-max min-w-full pr-3", n === a && line && "bg-sky-400/15")}><span className="w-9 shrink-0 pr-2 text-right text-zinc-600 select-none">{n}</span><span className="whitespace-pre text-zinc-200">{x}</span></div>; })}</div>;
}

/** A long text in a mono box with a copy button. */
export function MonoBox({ text, name, max = "max-h-[45vh]" }: { text: string; name: string; max?: string }) {
  return <div><pre data-long={name} className={cn("num overflow-auto rounded-md bg-zinc-950 p-2.5 text-xs leading-[1.55] whitespace-pre-wrap text-zinc-200", max)}>{text}</pre>
    <button type="button" onClick={() => copy(text)} className="mt-1 flex items-center gap-1 text-2xs text-zinc-400 hover:text-zinc-100"><Copy className="size-3" />Copy</button></div>;
}

/** The full prompt of a step (and the system text, if there is one), loaded on demand. Steps are loaded once per page. */
const steps = new Map<string, Promise<AiStepFull>>();
export const loadStep = (id: string) => { let p = steps.get(id); if (!p) { p = api<AiStepFull>(`/api/steps/${encodeURIComponent(id)}`); steps.set(id, p); p.catch(() => steps.delete(id)); } return p; };
export function FullPrompt({ stepId }: { stepId: string }) {
  const [s, set] = useState<AiStepFull | null>(null), [err, setErr] = useState("");
  useEffect(() => { let on = true; set(null); setErr(""); loadStep(stepId).then((x) => on && set(x)).catch((e) => on && setErr((e as Error).message)); return () => { on = false; }; }, [stepId]);
  if (err) return <p className="text-xs text-rose-300">The prompt can not be loaded: {err}</p>;
  if (!s) return <p className="text-xs text-zinc-500">Loading the prompt…</p>;
  return <div data-fullprompt={stepId} className="space-y-2">
    {s.promptState && <p className="text-xs text-amber-200">{{ cut: "This prompt was cut off when it was saved.", template: "This is the code template the prompt was built from.", rebuilt: "This prompt was rebuilt from the files it was made from.", missing: "The prompt was not recorded." }[s.promptState]}</p>}
    <p className="text-xs text-zinc-400">The prompt, as the AI got it <span className="num">({fmt(s.promptText.length)} characters)</span></p>
    <MonoBox text={s.promptText || "The prompt was not recorded."} name="prompt" />
    {s.systemText && <><p className="text-xs text-zinc-400">The system text it also got <span className="num">({fmt(s.systemText.length)} characters)</span></p><MonoBox text={s.systemText} name="system" max="max-h-60" /></>}
  </div>;
}
