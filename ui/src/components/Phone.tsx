import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Pencil } from "lucide-react";
import { useBuilt } from "@/lib/api";
import { useFrame } from "@/lib/player";
import { canChange, isActive, toCompare, unsent, use, type Studio } from "@/lib/store";
import { compAt, lineAt, voiceOf } from "@/lib/util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { InspectTab } from "./Inspect";
import { ViewOnly } from "./bits";
import { About, MicButton, NotesTab, useAutoSave, useMic } from "./Notes";
import { RunsTab } from "./Runs";
import { OldVersion, SaveState, SendBox } from "./Sheets";
import { Clock, Stage } from "./Stage";

/** Phone: watch, note, approve, send, compare. Nothing else. */
export function Phone({ st }: { st: Studio }) {
  const m = use(st, (s) => s.m)!, view = use(st, (s) => s.view), d = use(st, (s) => s.draft), notes = use(st, (s) => s.notes), jobs = use(st, (s) => s.jobs), range = use(st, (s) => s.range), i = useFrame(st.player, (f) => lineAt(m, f)), line = m.script[i], built = useBuilt("send"), ch = use(st, canChange), sendOk = built && ch, soon = useAutoSave(st), { s: mc } = useMic();
  const [panel, setPanel] = useState<"notes" | "runs" | "inspect" | null>(null), box = useRef<HTMLTextAreaElement>(null), sheet = use(st, (s) => s.sheet), un = unsent({ notes }).length, ready = jobs.find(toCompare), tabWanted = use(st, (s) => s.tab), seen = useRef(tabWanted);
  useEffect(() => { if (tabWanted !== seen.current) { seen.current = tabWanted; if (tabWanted === "runs") setPanel("runs"); } }, [tabWanted]);
  const start = () => { if (!st.s.draft) st.openDraft(); }, fix = () => { if (d?.text.trim() || d?.box) { st.saveDraft(true); box.current?.blur(); } else { start(); box.current?.focus(); } };
  const ok = () => { if (d && !d.text.trim()) st.cancelDraft(false); st.approve(); };
  const shut = () => { setPanel(null); st.set({ sheet: null }); if (st.s.tab === "runs") { seen.current = "notes"; st.set({ tab: "notes" }); } };
  return (
    <div data-phone className="flex min-h-dvh flex-col gap-2 px-3 pb-[max(12px,env(safe-area-inset-bottom))]">
      <header className="-mx-1 flex h-11 items-center gap-1"><Button asChild variant="ghost" className="size-11"><a href="#/" aria-label="All videos"><ArrowLeft /></a></Button><h1 className="min-w-0 flex-1 truncate text-sm font-medium">{m.title}</h1>{!m.editable && <ViewOnly />}<span className="num text-xs text-zinc-400">{view}</span></header>
      <OldVersion st={st} />
      <div className="mx-auto shrink-0" style={{ width: `min(100%, calc(51dvh * ${m.w / m.h}))`, aspectRatio: m.w / m.h }}><Stage st={st} touch /></div>
      <Scrub st={st} />
      <p className="flex min-h-10 gap-2 text-base leading-snug text-zinc-200"><span className="num pt-1 text-2xs text-zinc-500">{line?.n}</span><span className="line-clamp-2">{line?.spoken ?? ""}</span></p>
      <div className={cn("flex items-end rounded-xl border border-zinc-700 bg-card pl-3", d && "border-sky-400/70")}>
        <div className="min-w-0 flex-1 py-2">{d && <div className="pr-2 pb-1"><About st={st} big /></div>}<textarea ref={box} rows={1} aria-label="Note" value={d?.text ?? ""} onFocus={start} onChange={(e) => { start(); st.patchDraft({ text: e.target.value }); }} placeholder={mc === "on" ? "Listening…" : mc === "busy" ? "Turning speech into text…" : range ? "What is wrong in this range?" : "Type a note…"} className="field-sizing-content max-h-28 w-full resize-none bg-transparent text-[16px] leading-6 outline-none placeholder:text-zinc-500" /></div><MicButton st={st} big />
      </div>
      <div aria-live="polite" className="-my-1 min-h-4">{soon ? <span className="text-xs text-zinc-400">Saves in a moment…</span> : <SaveState st={st} />}</div>
      <div className="grid grid-cols-2 gap-2"><Button variant="outline" className="h-12 text-base" data-ok onClick={ok}><Check className="text-emerald-400" />OK, lock it</Button><Button variant={d ? "default" : "outline"} className="h-12 text-base" data-fix onClick={fix}><Pencil />{d?.text.trim() ? "Save fix" : "Fix"}</Button></div>
      {!m.editable && <p className="-mt-1 text-xs text-zinc-400">View only: the Studio cannot rebuild this video yet. Your notes are kept; copy them for the AI.</p>}{ready ? <Button className="h-12 text-base" variant={d ? "outline" : "default"} onClick={() => st.openCompare(ready)}>Compare {ready.base} → {ready.result}</Button> : sendOk ? <Button className="h-12 text-base" data-main="send" variant={d || !un ? "outline" : "default"} disabled={!un} onClick={() => st.set({ sheet: "send" })}>Send to AI{un ? ` (${un})` : ""}</Button> : <Button className="h-12 text-base" data-main="copy" variant={d || !un ? "outline" : "default"} disabled={!un} onClick={() => void st.copyNotes()}>Copy notes for AI{un ? ` (${un})` : ""}</Button>}
      <div className="grid grid-cols-3 gap-1"><Button variant="ghost" className="h-11 text-zinc-300" onClick={() => setPanel("notes")}>Notes{notes.length ? ` (${notes.length})` : ""}</Button><Button variant="ghost" className="h-11 text-zinc-300" onClick={() => setPanel("runs")}>Runs{jobs.some(isActive) && <span className="breathe size-2 rounded-full bg-violet-400" aria-label="working" />}</Button><Button variant="ghost" className="h-11 text-zinc-300" onClick={() => { const f = st.player.pos, v = line && voiceOf(m, line.n), c = v ?? compAt(m, "picture", f); if (c) st.set({ sel: [c.id] }); setPanel("inspect"); }}>Details</Button></div>
      <Sheet open={panel !== null || sheet === "send"} onOpenChange={(o) => !o && shut()}><SheetContent side="bottom" className="max-h-[82dvh] gap-0 rounded-t-xl"><SheetHeader className="pb-1"><SheetTitle className={sheet === "send" ? "sr-only" : ""}>{sheet === "send" ? "Send" : panel === "notes" ? "Notes" : panel === "runs" ? "Runs" : "Details"}</SheetTitle><SheetDescription className="sr-only">Panel</SheetDescription></SheetHeader><div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">{sheet === "send" ? <SendBox st={st} phone /> : panel === "notes" ? <NotesTab st={st} phone /> : panel === "runs" ? <RunsTab st={st} /> : panel === "inspect" ? <InspectTab st={st} readOnly /> : null}</div></SheetContent></Sheet>
    </div>
  );
}
/** Scrub bar with note dots. Tap or drag to seek; hold, then drag, to mark a range. */
function Scrub({ st }: { st: Studio }) {
  const m = use(st, (s) => s.m)!, notes = use(st, (s) => s.notes), range = use(st, (s) => s.range), bar = useRef<HTMLDivElement>(null), head = useRef<HTMLDivElement>(null), hold = useRef<{ f: number; t: any; on: boolean; x: number } | null>(null);
  useEffect(() => { const f = (n: number) => { if (head.current) head.current.style.left = `${(n / m.frames) * 100}%`; bar.current?.setAttribute("aria-valuenow", String(n)); bar.current?.setAttribute("aria-valuetext", `${(n / m.fps).toFixed(1)} seconds`); }; f(st.player.pos); return st.player.on(f); }, [m, st]);
  const at = (x: number) => { const r = bar.current!.getBoundingClientRect(); return Math.max(0, Math.min(m.frames - 1, Math.floor(((x - r.left) / r.width) * m.frames))); };
  const down = (e: React.PointerEvent) => { e.currentTarget.setPointerCapture(e.pointerId); const f = at(e.clientX); st.player.seek(f); hold.current = { f, x: e.clientX, on: false, t: setTimeout(() => { if (hold.current) { hold.current.on = true; navigator.vibrate?.(15); st.set({ range: [f, f + 1] }); } }, 450) }; };
  const move = (e: React.PointerEvent) => { const h = hold.current; if (!h) return; const f = at(e.clientX); if (h.on) st.set({ range: [Math.min(h.f, f), Math.max(h.f, f) + 1] }); else { if (Math.abs(e.clientX - h.x) > 6) clearTimeout(h.t); st.player.seek(f); } };
  const up = () => { clearTimeout(hold.current?.t); hold.current = null; };
  return (
    <div className="flex items-center gap-3"><div ref={bar} data-scrub role="slider" tabIndex={0} aria-label="Position" aria-valuemin={0} aria-valuemax={m.frames - 1} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onContextMenu={(e) => e.preventDefault()} className="relative h-11 flex-1 touch-none select-none">
      <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-zinc-700" />{m.script.map((l) => <span key={l.n} className="absolute top-1/2 h-3 w-px -translate-y-1/2 bg-zinc-500" style={{ left: `${(l.f0 / m.frames) * 100}%` }} />)}
      {range && <span data-range className="absolute top-1/2 h-5 -translate-y-1/2 rounded-sm bg-yellow-400/40" style={{ left: `${(range[0] / m.frames) * 100}%`, width: `${((range[1] - range[0]) / m.frames) * 100}%` }} />}
      {notes.filter((n) => !["accepted", "closed"].includes(n.status)).map((n) => <span key={n.id} className="absolute top-1 size-2 -translate-x-1/2 rounded-full bg-rose-500" style={{ left: `${(n.frame / m.frames) * 100}%` }} />)}
      <div ref={head} className="absolute top-1/2 size-5 -translate-1/2 rounded-full border-2 border-zinc-950 bg-white" /></div>
      <PhoneClock st={st} /></div>
  );
}
const PhoneClock = ({ st }: { st: Studio }) => <Clock p={st.player} className="max-w-[58px] overflow-hidden text-xs" />;
