// The "AI actions" view of the Board tab: every local-model call and tool run of a piece of work, read live from its ACTIONS.jsonl.
// Any project may write one (format: shared/actions.ts). Filters by phase and by actor; newest line on top; a click opens the whole line.
import { modelLabel, whereOf } from "@shared/aiview";
import { timeZone } from "@shared/models";
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, FileImage, FileText, Pause, RefreshCw, Search, X } from "lucide-react";
import { type ActionFeed, type ActionLine, type ActionLog } from "@shared/actions";
import { api } from "@/lib/api";
import { ago, dur, many } from "@/lib/util";
import { cn } from "@/lib/utils";
import { CANVAS, MonoBox, ViewSwitch, short, type BoardView } from "./board/common";

/** What another view asks the feed to show: a log and a phase (from a work box). `n` changes on each ask. */
export interface ActionsWant { log: string; phase?: string; n: number }

const POLL_MS = 4000, PAGE = 200;
const PICTURE = /\.(jpe?g|png|webp)$/i;
const placeOf = (a: string) => { const w = whereOf(a); return w.place === "unknown" ? null : w.local ? "local" : "cloud"; };
const actorHex = (a: string) => ({ local: "#6ee7b7", cloud: "#a5b4fc", none: undefined } as Record<string, string | undefined>)[placeOf(a) ?? "none"];
const PHASE_HEX = ["#7dd3fc", "#c4b5fd", "#fcd34d", "#f9a8d4", "#6ee7b7", "#fdba74"];
const time = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso || "no time" : d.toLocaleTimeString("en-US", { timeZone: timeZone(), hour: "numeric", minute: "2-digit", second: "2-digit" }).replace(" AM", " am").replace(" PM", " pm"); };
const day = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { timeZone: timeZone(), month: "short", day: "numeric" }); };
const fileUrl = (log: string, p: string) => `/api/actions/file?log=${encodeURIComponent(log)}&path=${encodeURIComponent(p)}`;

/** The lines of one log, read again every few seconds while "Live" is on (only the new lines come over the wire). */
function useFeed(log: string | null, live: boolean) {
  const [lines, setLines] = useState<ActionLine[]>([]), [info, setInfo] = useState<ActionLog | null>(null), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const have = useRef(0), key = useRef<string | null>(null);
  const pull = useRef<() => Promise<void>>(async () => {});
  pull.current = async () => {
    if (!log) return; const k = log; setBusy(true);
    try {
      const f = await api<ActionFeed>(`/api/actions/feed?log=${encodeURIComponent(log)}&after=${have.current}`); if (key.current !== k) return;
      if (f.total < have.current) { have.current = 0; setLines([]); return void (await pull.current()); } // the file was rewritten: read it all again
      if (f.lines.length) { have.current = f.total; setLines((ls) => [...ls, ...f.lines]); }
      setInfo(f.log); setErr("");
    } catch (e) { if (key.current === k) setErr((e as Error).message); } finally { if (key.current === k) setBusy(false); }
  };
  useEffect(() => { key.current = log; have.current = 0; setLines([]); setInfo(null); setErr(""); void pull.current(); }, [log]);
  useEffect(() => { if (!live || !log) return; const t = setInterval(() => { if (!document.hidden) void pull.current(); }, POLL_MS); return () => clearInterval(t); }, [live, log]);
  return { lines, info, err, busy, refresh: () => void pull.current() };
}

export function ActionsView({ view, setView, want, defaultLog }: { view: BoardView; setView: (v: BoardView) => void; want: ActionsWant | null; defaultLog?: string }) {
  const [logs, setLogs] = useState<ActionLog[] | null>(null), [logsErr, setLogsErr] = useState("");
  const [log, setLog] = useState<string | null>(null), [phase, setPhase] = useState<string | null>(null), [actor, setActor] = useState<string | null>(null);
  const [q, setQ] = useState(""), [live, setLive] = useState(true), [open, setOpen] = useState<Set<number>>(new Set()), [shown, setShown] = useState(PAGE);
  useEffect(() => { api<ActionLog[]>("/api/actions").then(setLogs).catch((e) => setLogsErr((e as Error).message)); }, []);
  // the log: what a box asked for, else the one of this video's board, else the newest
  useEffect(() => { if (log || !logs?.length) return; setLog(logs.find((l) => l.id === defaultLog)?.id ?? [...logs].sort((a, b) => b.updated.localeCompare(a.updated))[0].id); }, [logs, log, defaultLog]);
  useEffect(() => { if (!want) return; setLog(want.log); setPhase(want.phase ?? null); setActor(null); setQ(""); setShown(PAGE); }, [want]);
  const { lines, info, err, busy, refresh } = useFeed(log, live);

  const count = (k: "phase" | "actor") => { const m = new Map<string, number>(); for (const l of lines) m.set(l[k], (m.get(l[k]) ?? 0) + 1); return [...m].sort((a, b) => a[0].localeCompare(b[0])); };
  const phases = useMemo(() => count("phase"), [lines]); // eslint-disable-line react-hooks/exhaustive-deps
  const actors = useMemo(() => count("actor"), [lines]); // eslint-disable-line react-hooks/exhaustive-deps
  const phaseHex = (p: string) => PHASE_HEX[Math.max(0, phases.findIndex(([x]) => x === p)) % PHASE_HEX.length];
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const list = useMemo(() => lines.filter((l) => (!phase || l.phase === phase) && (!actor || l.actor === actor) && (!words.length || words.every((w) => `${l.action} ${l.input} ${l.output} ${l.files.join(" ")}`.toLowerCase().includes(w)))).reverse(),
    [lines, phase, actor, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (n: number) => setOpen((s) => { const t = new Set(s); if (t.has(n)) t.delete(n); else t.add(n); return t; });
  const chip = (on: boolean, text: React.ReactNode, onClick: () => void, hex?: string, attr?: Record<string, string>) =>
    <button type="button" aria-pressed={on} onClick={onClick} {...attr} className={cn("flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors", on ? "border-sky-300/70 bg-sky-400/20 text-sky-50" : "border-zinc-600 bg-zinc-800 text-zinc-300 hover:text-zinc-50")}>
      {hex && <span aria-hidden className="size-2 rounded-full" style={{ background: hex }} />}{text}</button>;

  return <div data-board-view="actions" className="flex h-full min-h-[420px] w-full flex-col">
    <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-zinc-800 bg-card px-3 py-1.5">
      <ViewSwitch view={view} set={setView} />
      {logs && logs.length > 1 ? <select data-actions-log aria-label="Which action log" value={log ?? ""} onChange={(e) => { setLog(e.target.value); setPhase(null); setActor(null); }} className="h-7 rounded-md border border-zinc-600 bg-zinc-800 px-2 text-sm text-zinc-100">
        {logs.map((l) => <option key={l.id} value={l.id}>{l.title} ({l.lines})</option>)}</select>
        : info && <span data-actions-log className="text-sm font-medium text-zinc-100">{info.title}</span>}
      <button type="button" data-live aria-pressed={live} onClick={() => setLive(!live)} title={live ? "New lines show by themselves. Click to stop." : "Click to show new lines by themselves."}
        className={cn("flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs", live ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-200" : "border-zinc-600 bg-zinc-800 text-zinc-300")}>
        {live ? <><span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" /><span className="relative inline-flex size-2 rounded-full bg-emerald-400" /></span>Live</> : <><Pause className="size-3.5" />Paused</>}</button>
      <button type="button" aria-label="Read the log again" title="Read the log again" onClick={refresh} className="grid size-7 place-items-center rounded-md text-zinc-300 hover:bg-zinc-700"><RefreshCw className={cn("size-4", busy && "animate-spin")} /></button>
      <label className="relative ml-auto flex items-center"><Search className="pointer-events-none absolute left-2 size-3.5 text-zinc-500" /><input data-actions-search value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the lines" className="h-7 w-56 rounded-md border border-zinc-600 bg-zinc-800 pr-2 pl-7 text-sm text-zinc-100 placeholder:text-zinc-500" /></label>
      <span data-actions-count className="num text-xs text-zinc-400">{list.length === lines.length ? many(lines.length, "line") : `${list.length} of ${lines.length} lines`}</span>
    </div>
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-zinc-800 bg-zinc-900/60 px-3 py-1.5">
      <span className="mr-1 text-2xs font-semibold tracking-wide text-zinc-500 uppercase">Phase</span>
      {chip(!phase, "All", () => setPhase(null), undefined, { "data-phase": "" })}
      {phases.map(([p, n]) => chip(phase === p, <>{p}<span className="num text-zinc-400">{n}</span></>, () => setPhase(phase === p ? null : p), phaseHex(p), { "data-phase": p }))}
      <span className="mr-1 ml-4 text-2xs font-semibold tracking-wide text-zinc-500 uppercase">Who</span>
      {chip(!actor, "All", () => setActor(null), undefined, { "data-actor": "" })}
      {actors.map(([a, n]) => chip(actor === a, <>{modelLabel(a) ?? a}<span className="num text-zinc-400">{n}</span></>, () => setActor(actor === a ? null : a), actorHex(a) ?? "#a1a1aa", { "data-actor": a }))}
      {info && <span className="ml-auto text-2xs text-zinc-500">{short(info.dir)} · last line {ago(info.updated)}</span>}
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto" style={{ background: CANVAS }}>
      {logsErr || err ? <p data-actions-error className="p-6 text-center text-base text-amber-200">The action log can not be read: {logsErr || err}</p>
        : logs && !logs.length ? <div className="mx-auto max-w-lg space-y-2 p-6 text-center text-zinc-300"><p className="text-base">No action log yet</p><p className="text-sm text-zinc-400">This view is optional. It shows, line by line, what an AI does while it works on a video. To use it, let your AI write a file ACTIONS.jsonl in the project folder. The format is in docs/PROJECT-CONTRACT.md.</p></div>
        : !info ? <p className="p-6 text-center text-base text-zinc-300">Loading the AI actions…</p>
        : !list.length ? <p data-actions-empty className="p-6 text-center text-base text-zinc-300">{lines.length ? "No line fits these filters." : "This log has no lines yet. New lines show here by themselves."}</p>
        : <ol className="mx-auto max-w-[1400px] space-y-1.5 p-3">
          {list.slice(0, shown).map((l) => <Row key={l.n} l={l} log={log!} open={open.has(l.n)} toggle={() => toggle(l.n)} phaseHex={phaseHex(l.phase)} />)}
          {list.length > shown && <li><button type="button" onClick={() => setShown(shown + PAGE)} className="w-full rounded-lg border border-zinc-700 bg-zinc-800/60 py-2 text-sm text-zinc-200 hover:border-sky-400/60">Show {Math.min(PAGE, list.length - shown)} older lines ({list.length - shown} left)</button></li>}
        </ol>}
    </div>
  </div>;
}

function Row({ l, log, open, toggle, phaseHex }: { l: ActionLine; log: string; open: boolean; toggle: () => void; phaseHex: string }) {
  const place = placeOf(l.actor), hex = actorHex(l.actor) ?? "#a1a1aa";
  return <li data-action={l.n} data-action-phase={l.phase} data-action-actor={l.actor} className={cn("rounded-lg border bg-[#26262b] transition-colors", open ? "border-sky-300/50" : "border-zinc-700/80 hover:border-zinc-500")}>
    <button type="button" aria-expanded={open} onClick={toggle} className="grid w-full grid-cols-[88px_34px_150px_minmax(0,1fr)] items-start gap-3 px-3 py-2 text-left">
      <span className="num pt-0.5 text-xs leading-tight text-zinc-300">{time(l.ts)}<br /><span className="text-2xs text-zinc-500">{day(l.ts)}</span></span>
      <span data-phase-badge className="grid h-6 place-items-center rounded-md text-xs font-bold text-zinc-950" style={{ background: phaseHex }} title={`Phase ${l.phase}`}>{l.phase}</span>
      <span className="flex min-w-0 flex-col gap-0.5"><span className="flex items-center gap-1.5 text-sm font-medium" style={{ color: hex }}><span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: hex }} />{l.actor}</span>
        {place && <span data-where={place} className={cn("w-fit rounded-md px-1.5 py-0.5 text-2xs font-medium", place === "local" ? "bg-emerald-400/15 text-emerald-300" : "bg-indigo-500/20 text-indigo-200")}>{place === "local" ? "Local" : "Cloud"}</span>}</span>
      <span className="min-w-0">
        <span className="flex items-center gap-2">{open ? <ChevronDown className="size-4 shrink-0 text-zinc-400" /> : <ChevronRight className="size-4 shrink-0 text-zinc-400" />}
          <span className="truncate text-[15px] font-semibold text-zinc-50">{l.action}</span>
          {l.ok === true && <Check aria-label="ok" className="size-4 shrink-0 text-emerald-300" />}{l.ok === false && <span className="flex shrink-0 items-center gap-0.5 rounded bg-rose-500/20 px-1.5 text-2xs font-medium text-rose-200"><X className="size-3" />failed</span>}
          {l.ms !== undefined && <span className="num shrink-0 text-2xs text-zinc-500">{dur(l.ms)}</span>}
          {l.files.length > 0 && <span className="num ml-auto shrink-0 text-2xs text-zinc-400">{many(l.files.length, "file")}</span>}</span>
        {!open && <>{l.input && <span className="mt-0.5 block truncate text-xs text-zinc-400"><span className="text-zinc-500">In: </span>{l.input}</span>}
          {(l.output || l.bad) && <span className="block truncate text-xs text-zinc-300"><span className="text-zinc-500">Out: </span>{l.bad ?? l.output}</span>}</>}
      </span>
    </button>
    {open && <div data-action-open className="space-y-2.5 border-t border-zinc-700/80 px-3 py-2.5 text-sm text-zinc-200">
      {l.bad && <div><p className="mb-1 text-xs text-amber-200">Line {l.n} is not JSON. Its text:</p><MonoBox text={l.bad} name="bad" max="max-h-60" /></div>}
      {l.input && <div><p className="mb-1 text-xs text-zinc-400">Input (prompt or command)</p><MonoBox text={l.input} name="input" max="max-h-72" /></div>}
      {l.output && <div><p className="mb-1 text-xs text-zinc-400">Output</p><MonoBox text={l.output} name="output" max="max-h-72" /></div>}
      {l.files.length > 0 && <div><p className="mb-1 text-xs text-zinc-400">Files ({l.files.length})</p><Files log={log} files={l.files} /></div>}
      <p className="num text-2xs text-zinc-500">Line {l.n} · {l.ts}</p>
    </div>}
  </li>;
}

/** The files of a line: pictures as small images (a click opens them big), other files as paths that open as text. */
function Files({ log, files }: { log: string; files: string[] }) {
  const pics = files.filter((f) => PICTURE.test(f)), rest = files.filter((f) => !PICTURE.test(f)), [big, setBig] = useState<string | null>(null), [text, setText] = useState<{ f: string; t: string } | null>(null);
  const openText = (f: string) => { if (text?.f === f) return setText(null); api<{ text: string }>(fileUrl(log, f)).then((r) => setText({ f, t: r.text })).catch((e) => setText({ f, t: `This file can not be shown here (${(e as Error).message}). Copy the path and open it in your editor.` })); };
  return <div className="space-y-2">
    {pics.length > 0 && <div className="flex flex-wrap gap-2">{pics.slice(0, 24).map((f) => <button key={f} type="button" onClick={() => setBig(f)} title={short(f)} className="overflow-hidden rounded-md border border-zinc-700 hover:border-sky-300">
      <Pic src={fileUrl(log, f)} alt={short(f)} className="h-20 w-32 object-cover" /></button>)}</div>}
    {rest.length > 0 && <ul className="space-y-1">{rest.map((f) => <li key={f}><button type="button" data-action-file onClick={() => openText(f)} title={f} className="num flex max-w-full items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800/80 px-2 py-1 text-left text-xs text-sky-200 hover:border-sky-400/60"><FileText className="size-3.5 shrink-0" /><span className="truncate">{short(f)}</span></button></li>)}</ul>}
    {text && <MonoBox text={text.t} name="file" max="max-h-80" />}
    {big && <div className="fixed inset-0 z-50 grid place-items-center bg-black/75 p-6" onClick={() => setBig(null)}><figure className="max-h-full max-w-full"><Pic src={fileUrl(log, big)} alt={short(big)} className="max-h-[85vh] max-w-[90vw] rounded-lg object-contain" /><figcaption className="num mt-2 text-center text-xs text-zinc-300">{short(big)} · click to close</figcaption></figure></div>}
  </div>;
}
function Pic({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [bad, setBad] = useState(false);
  if (bad) return <span className={cn("grid place-items-center bg-zinc-800 text-2xs text-zinc-500", className)}><FileImage className="size-4" />not shown</span>;
  return <img src={src} alt={alt} loading="lazy" onError={() => setBad(true)} className={cn("bg-zinc-800", className)} />;
}
