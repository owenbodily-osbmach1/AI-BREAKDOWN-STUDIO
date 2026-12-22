import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowLeft, BookMarked, Copy, Keyboard } from "lucide-react";
import { useBuilt } from "@/lib/api";
import { setSlot } from "@/lib/slot";
import { canChange, isActive, nextAction, open, toCompare, unsent, use, type Studio, type Tab } from "@/lib/store";
import { lineAt } from "@/lib/util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ApplyBar } from "./Controls";
import { Compare } from "./Compare";
import { InspectTab } from "./Inspect";
import { micDown, micUp, NotesTab } from "./Notes";
import { Phone } from "./Phone";
import { RunsTab } from "./Runs";
import { Script } from "./Script";
import { OldVersion, SaveState, SendBox, Sheets, Versions } from "./Sheets";
import { flip, Stage, Transport } from "./Stage";
import { Timeline, timelineHeight } from "./Timeline";
import { Kbd, Skel, Tip, useMedia, VIEW_ONLY, ViewOnly } from "./bits";

const Board = lazy(() => import("./Board")); // the Board tab: loads on first open
type PanelTab = Tab | "board";

export function Editor({ id }: { id: string }) {
  const [st] = useState(() => open(id)), m = use(st, (s) => s.m), err = use(st, (s) => s.loadError), phone = useMedia("(max-width: 699px)"), compare = use(st, (s) => s.compare), ready = use(st, (s) => s.jobs.some(toCompare));
  useEffect(() => st.start(), [st]);
  useEffect(() => { document.title = `${ready ? "● " : ""}${m?.title ?? "Video"} · AI Breakdown Studio`; }, [m?.title, ready]);
  useEffect(() => { if (!phone) return keys(st); }, [st, phone]);
  if (!m) return (
    <main className="mx-auto max-w-md px-4 py-16">{err ? <div className="space-y-3"><h1 className="text-lg font-semibold">This video did not open</h1><p role="alert" className="text-sm text-zinc-400">{err.message}</p><div className="flex gap-2"><Button onClick={() => void st.load()}>Try again</Button><Button asChild variant="ghost"><a href="#/">All videos</a></Button></div></div> : <Skel rows={6} />}</main>
  );
  if (phone && m.visibility === "private") return <main className="space-y-3 px-4 py-16"><h1 className="text-lg font-semibold">This video is private</h1><p className="text-sm text-zinc-400">Open it on the computer.</p><Button asChild variant="outline" className="h-11"><a href="#/">All videos</a></Button></main>;
  return <>{phone ? <Phone st={st} /> : <Desk st={st} />}{compare && <Compare key={compare.a + compare.b} st={st} view={compare} />}<Sheets st={st} /></>;
}

function Desk({ st }: { st: Studio }) {
  const old = use(st, (s) => !!s.m && s.m.versions.some((v) => v.current && v.id !== s.view)), m = use(st, (s) => s.m)!, focus = use(st, (s) => s.focus), tab = use(st, (s) => s.tab) as PanelTab, sheet = use(st, (s) => s.sheet), un = use(st, (s) => unsent(s).length), busy = use(st, (s) => s.jobs.filter(isActive).length), wait = use(st, (s) => s.jobs.some((j) => j.state === "needs_owner" || toCompare(j))), tl = timelineHeight(m), ratio = m.w / m.h;
  const tabs: [PanelTab, string, React.ReactNode][] = [["notes", "Notes", un ? <span className="num rounded-full bg-rose-500/20 px-1.5 text-2xs leading-4 text-rose-300">{un}</span> : null], ["inspect", "Inspect", null], ["runs", "Runs", busy || wait ? <span className={cn("size-2 rounded-full", wait ? "bg-sky-400" : "breathe bg-violet-400")} aria-label={wait ? "waits for you" : "working"} /> : null], ["board", "Board", null]];
  return (
    <div className="grid h-dvh grid-cols-[minmax(0,1fr)] overflow-hidden" style={{ gridTemplateRows: `44px ${old ? "40px " : ""}minmax(0,1fr) ${tl}px`, "--stage-h": `calc(100dvh - ${44 + (old ? 40 : 0) + tl + 36 + 24}px)` } as React.CSSProperties}>
      <header className="flex items-center gap-2 border-b bg-card px-2">
        <Tip text="All videos" side="bottom"><Button asChild variant="ghost" size="icon-sm"><a href="#/" aria-label="All videos"><ArrowLeft /></a></Button></Tip>
        <h1 className="truncate text-sm font-medium">{m.title}</h1>{!m.editable && <Tip text={VIEW_ONLY} side="bottom"><span><ViewOnly /></span></Tip>}<Versions st={st} /><SaveState st={st} /><ToastSlot />
        <Tip text="Rules for every prompt" side="bottom"><Button variant="ghost" size="icon-sm" className="text-zinc-400" aria-label="Rules" onClick={() => st.set({ sheet: "rules" })}><BookMarked /></Button></Tip>
        <Tip text="All keys (?)" side="bottom"><Button variant="ghost" size="icon-sm" className="text-zinc-400" aria-label="Keys" onClick={() => st.set({ sheet: "keys" })}><Keyboard /></Button></Tip>
        <Main st={st} />
      </header>
      <OldVersion st={st} desk />
      <div className={cn("grid min-h-0", focus ? "grid-cols-[204px_minmax(0,1fr)]" : "grid-cols-[minmax(300px,1fr)_auto_minmax(420px,1.5fr)]")}>
        <div className={cn("min-h-0", focus ? "hidden" : "grid")}><Script st={st} /></div>
        <section aria-label="Player" className="flex min-h-0 flex-col items-center px-3 pt-3"><div className="shrink-0" style={{ width: focus ? Math.min(180, 320 * ratio) : `min(calc(var(--stage-h) * ${ratio}), calc(100vw - 760px))`, aspectRatio: ratio }}><Stage st={st} /></div><div className="w-full" style={{ minWidth: focus ? 0 : 320 }}><Transport st={st} mini={focus} /></div></section>
        <section aria-label="Panel" className="flex min-h-0 flex-col border-l bg-card">
          <div role="tablist" aria-label="Panel" className="flex h-9 shrink-0 items-end gap-1 border-b px-2">{tabs.map(([k, t, b]) => <button key={k} role="tab" id={`tab-${k}`} aria-selected={tab === k} aria-controls="panel" onClick={() => st.set({ tab: k as Tab, sheet: sheet === "send" ? null : sheet, ...(k === "board" ? { focus: true } : tab === "board" ? { focus: false } : {}) })} className={cn("flex h-9 items-center gap-1.5 border-b-2 border-transparent px-2.5 text-sm text-zinc-400 hover:text-zinc-200", tab === k && "border-sky-400 text-zinc-50")}>{t}{b}</button>)}</div>
          {tab === "board" && sheet !== "send" ? <div role="tabpanel" id="panel" aria-labelledby="tab-board" className="min-h-0 flex-1"><Suspense fallback={<div className="p-4"><Skel rows={4} /></div>}><Board st={st} /></Suspense></div> : <div role="tabpanel" id="panel" aria-labelledby={`tab-${tab}`} className="min-h-0 flex-1 overflow-y-auto p-4"><div className={cn(focus && "mx-auto max-w-4xl")}>{sheet === "send" ? <SendBox st={st} /> : tab === "notes" ? <NotesTab st={st} /> : tab === "inspect" ? <InspectTab st={st} /> : <RunsTab st={st} />}</div></div>}
          <ApplyBar st={st} />
        </section>
      </div>
      <Timeline st={st} />
    </div>
  );
}
/** The header button: always the next thing to do. It is filled only when nothing else on the screen is. */
function Main({ st }: { st: Studio }) {
  const act = use(st, nextAction), un = use(st, (s) => unsent(s).length), job = use(st, (s) => s.jobs.find(toCompare)), built = useBuilt("send"), editable = use(st, canChange), sendOk = built && editable, sheet = use(st, (s) => s.sheet);
  // a result that waits for them comes first; Send stays beside it, not filled
  if (act === "compare" && job) return <><Button size="sm" data-main="compare" onClick={() => st.openCompare(job)}>Compare {job.base} → {job.result}</Button>{un > 0 && (sendOk ? <Button size="sm" data-main="send" variant="outline" onClick={() => st.set({ sheet: "send", tab: "notes", focus: false })}>Send to AI ({un})<Kbd>G</Kbd></Button> : <Button size="sm" data-main="copy" variant="outline" onClick={() => void st.copyNotes()}><Copy />Copy notes for AI ({un})</Button>)}</>;
  const v = act === "send" && un > 0 && sheet !== "send" ? "default" : "outline";
  return sendOk ? <Button size="sm" data-main="send" variant={v} disabled={!un} onClick={() => st.set({ sheet: "send", tab: "notes", focus: false })}>Send to AI{un ? ` (${un})` : ""}<Kbd className={v === "default" ? "border-sky-800/40 bg-sky-700/30 text-zinc-950" : ""}>G</Kbd></Button> : <Button size="sm" data-main="copy" variant={v} disabled={!un} onClick={() => void st.copyNotes()}><Copy />Copy notes for AI{un ? ` (${un})` : ""}</Button>;
}

function keys(st: Studio) {
  // Hold V to talk: the note box gets the focus, so the key repeats of V must not reach it as "vvvv"
  let held = false; const swallow = (e: KeyboardEvent) => { if (held && (e.key === "v" || e.key === "V") && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); e.stopImmediatePropagation(); } };
  const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || (t.tagName === "INPUT" && !["checkbox", "radio", "range", "color"].includes((t as HTMLInputElement).type)));
  const down = (e: KeyboardEvent) => {
    if (typing(e.target) || st.s.compare || !st.s.m || document.querySelector("[data-slot=sheet-content],[data-slot=select-content]")) return; const p = st.player, m = st.s.m, k = e.key, el = e.target as HTMLElement;
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "z") { e.preventDefault(); st.undo(); return; } if (e.ctrlKey || e.metaKey || e.altKey) return;
    const arrows = (el as HTMLInputElement).type === "range" || (el as HTMLInputElement).type === "radio"; if (arrows && k.startsWith("Arrow")) return; if ((k === " " || k === "Enter") && el.closest("button,a,summary,input,[role=combobox]")) { if (k === "Enter" || el.tagName === "INPUT" || el.matches(":focus-visible")) return; }
    const jump = (d: number) => { const i = lineAt(m, p.pos), l = m.script[d < 0 ? (i >= 0 && p.pos - m.script[i].f0 > 15 ? i : Math.max(0, i - 1)) : Math.min(m.script.length - 1, i + 1)]; if (l) p.seek(l.f0); };
    const done = () => e.preventDefault();
    if (k === " ") { done(); p.toggle(); } else if (k === "ArrowLeft" || k === "ArrowRight") { done(); const d = k === "ArrowLeft" ? -1 : 1; if (e.shiftKey) p.pause(); p.seek(p.pos + d * (e.shiftKey ? 1 : m.fps)); }
    else if (k === "[") jump(-1); else if (k === "]") jump(1); else if (k === "i") st.mark("in"); else if (k === "o") st.mark("out"); else if (k === "x") st.mark("clear");
    else if (k === "n") { done(); if (!e.repeat) st.openDraft(); } else if (k === "v") { done(); if (!e.repeat) { held = true; void micDown(st); } }
    else if (k === "A") st.unlock(); else if (k === "a") st.approve(); else if (k === "r") { done(); dispatchEvent(new Event("studio:reply")); }
    else if (k === "g") { done(); if (unsent(st.s).length) (document.querySelector("[data-main=send],[data-main=copy]") as HTMLElement | null)?.click(); } else if (k === "`") flip(st);
    else if (k === "c") { const j = st.s.jobs.find(toCompare); if (j) st.openCompare(j); else { const c = m.versions.find((v) => v.current); if (c?.parent) { p.pause(); st.set({ compare: { a: c.parent, b: c.id } }); } } }
    else if (k === "1" || k === "2" || k === "3") st.set({ tab: (["notes", "inspect", "runs"] as const)[+k - 1], sheet: null }); else if (k === "f") st.set({ focus: !st.s.focus, tab: "inspect" }); else if (k === "?") st.set({ sheet: "keys" });
    else if (k === "-" || k === "=" || k === "+") dispatchEvent(new CustomEvent("studio:zoom", { detail: k === "-" ? -1 : 1 }));
    else if (k === "Escape") { if (st.s.sheet) st.set({ sheet: null }); else if (st.s.draft) st.cancelDraft(); else if (st.s.focus) st.set({ focus: false }); else if (st.s.range) st.mark("clear"); else st.set({ sel: [], openNote: null }); }
  };
  const up = (e: KeyboardEvent) => { if (e.key === "v" || e.key === "V") { if (held) e.preventDefault(); held = false; micUp(); } }, lost = () => { held = false; micUp(); };
  addEventListener("keydown", swallow, true); addEventListener("keydown", down); addEventListener("keyup", up); addEventListener("blur", lost); return () => { removeEventListener("keydown", swallow, true); removeEventListener("keydown", down); removeEventListener("keyup", up); removeEventListener("blur", lost); };
}

/** Keeps the free part of the top bar measured for the toasts. */
function ToastSlot() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => { const el = ref.current; if (!el) return; const f = () => { const r = el.getBoundingClientRect(); setSlot({ left: Math.round(r.left), width: Math.round(r.width) }); }; f(); const o = new ResizeObserver(f); o.observe(el); addEventListener("resize", f); return () => { o.disconnect(); removeEventListener("resize", f); setSlot(null); }; }, []);
  return <span ref={ref} data-toast-slot className="h-full flex-1" />;
}
