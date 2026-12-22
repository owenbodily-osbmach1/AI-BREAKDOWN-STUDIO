import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, CloudOff, Trash2, Redo2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import type { Rule } from "@shared/types";
import { api, ApiError, useBuilt } from "@/lib/api";
import { standing, unsent, use, type Studio } from "@/lib/store";
import { ago, many, targetText, ts } from "@/lib/util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useModelList } from "./Decide";
import { Empty, Kbd, Skel } from "./bits";

const KEYS: [string, [string, string][]][] = [
  ["Notes", [["N", "Note this moment"], ["Enter", "Save and play on, from 1 s before"], ["Shift Enter", "Save and stay"], ["Esc", "Cancel, or clear the selection"], ["V hold", "Talk instead of typing"], ["Alt 1 … 6", "Tags"], ["I  O  X", "Range start, range end, clear"], ["A", "Approve and lock"], ["Shift A", "Unlock"], ["R", "Reply to the open note"], ["Ctrl Z", "Undo the last note action"], ["G", "Send to the AI"]]],
  ["Player", [["Space", "Play or pause"], ["← →", "1 second"], ["Shift ← →", "1 frame"], ["[  ]", "Line before, next line"], ["`", "Flip to the version before"], ["-  =", "Timeline zoom"]]],
  ["Panels", [["1  2  3", "Notes, Inspect, Runs"], ["F", "Inspect full width"], ["C", "Compare the new version"], ["?", "This list"]]],
];
export function Sheets({ st }: { st: Studio }) {
  const which = use(st, (s) => s.sheet), close = () => st.set({ sheet: null });
  return (
    <>
      <Sheet open={which === "keys"} onOpenChange={(o) => !o && close()}><SheetContent className="overflow-y-auto data-[side=right]:sm:max-w-md"><SheetHeader><SheetTitle>Keys</SheetTitle><SheetDescription>They work when you are not typing in a box.</SheetDescription></SheetHeader><div className="space-y-5 px-4 pb-6">{KEYS.map(([t, ks]) => <section key={t}><h3 className="mb-1.5 text-xs font-medium text-zinc-400">{t}</h3><dl className="space-y-1.5">{ks.map(([k, d]) => <div key={k} className="grid grid-cols-[120px_1fr] items-center gap-3"><dt className="flex gap-1">{k.split(" ").filter(Boolean).map((x, i) => (x === "hold" || x === "…" ? <span key={i} className="text-xs text-zinc-500">{x}</span> : <Kbd key={i}>{x}</Kbd>))}</dt><dd className="text-sm">{d}</dd></div>)}</dl></section>)}</div></SheetContent></Sheet>
      <Sheet open={which === "rules"} onOpenChange={(o) => !o && close()}><SheetContent className="overflow-y-auto data-[side=right]:sm:max-w-md"><SheetHeader><SheetTitle>Rules</SheetTitle><SheetDescription>These go into every later prompt.</SheetDescription></SheetHeader>{which === "rules" && <Rules />}</SheetContent></Sheet>
    </>
  );
}
function Rules() {
  const [list, set] = useState<Rule[] | null>(null), [err, setErr] = useState<ApiError | null>(null), [t, setT] = useState("");
  const call = (p: string, m = "GET", b?: unknown) => api<Rule[]>(p, m, b).then((r) => { if (Array.isArray(r)) set(r); else return api<Rule[]>("/api/rules").then(set); }).catch((e) => { if (m === "GET") setErr(e); else toast.error(e.message); });
  useEffect(() => { void call("/api/rules"); }, []);
  if (err) return <div className="px-4"><Empty>{err.status === 501 ? "Rules are not built yet." : err.message}</Empty></div>; if (!list) return <div className="px-4"><Skel /></div>;
  return (
    <div data-rules className="space-y-3 px-4 pb-6">
      {list.length === 0 && <Empty>No rules yet. Open a note and press “Make this a rule”, or write one here.</Empty>}
      <ul className="space-y-1">{list.map((r) => <li key={r.id} className="flex items-start gap-2.5 py-1"><input type="checkbox" aria-label={`Use this rule: ${r.text}`} checked={r.enabled} onChange={(e) => void call(`/api/rules/${r.id}`, "PATCH", { enabled: e.target.checked })} className="mt-0.5 size-4 accent-sky-400" /><span className={cn("flex-1 text-sm", !r.enabled && "text-zinc-500")}>{r.text}</span><Button variant="ghost" size="icon-xs" aria-label="Delete the rule" className="text-zinc-500" onClick={() => void call(`/api/rules/${r.id}`, "DELETE")}><Trash2 /></Button></li>)}</ul>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (t.trim()) { void call("/api/rules", "POST", { text: t.trim() }); setT(""); } }}><input value={t} onChange={(e) => setT(e.target.value)} aria-label="New rule" placeholder="Write a rule" className="h-8 min-w-0 flex-1 rounded-md border border-zinc-700 bg-transparent px-2 text-sm placeholder:text-zinc-500" /><Button type="submit" variant="secondary" disabled={!t.trim()}>Add</Button></form>
    </div>
  );
}

/** Send: over the Notes tab, never over the video. */
export function SendBox({ st, phone }: { st: Studio; phone?: boolean }) {
  const notes = use(st, (s) => s.notes), m = use(st, (s) => s.m)!, un = unsent({ notes }), [off, setOff] = useState<string[]>([]), [busy, setBusy] = useState(false), all = useModelList(), code = (all ?? []).filter((x) => x.can.includes("code")), models = code.filter((x) => !(m.visibility !== "public" && x.where === "cloud")), usual = models.find((x) => x.available !== false), none = !!all && !usual, [model, setModel] = useState(""), ids = un.filter((n) => !off.includes(n.id)).map((n) => n.id), close = () => st.set({ sheet: null });
  const go = async () => { if (busy || !ids.length) return; setBusy(true); await st.send(ids, model || (usual && usual !== models[0] ? usual.id : undefined)); setBusy(false); };
  return (
    <div role="dialog" aria-label="Send to the AI" data-send onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") close(); }} className="space-y-3">
      <h2 className="text-base font-medium">Send {many(un.length, "note")} to the AI?</h2>
      <ul className="max-h-[42dvh] space-y-0.5 overflow-y-auto">{un.map((n) => <li key={n.id}><label className="flex cursor-pointer items-start gap-2.5 rounded-md px-1 py-1.5 hover:bg-zinc-800/60"><input type="checkbox" className="mt-0.5 size-4 accent-sky-400" checked={!off.includes(n.id)} onChange={(e) => setOff(e.target.checked ? off.filter((x) => x !== n.id) : [...off, n.id])} /><span className="num mt-px w-9 shrink-0 text-xs leading-5 text-zinc-400">{ts(n.frame, m.fps)}</span><span className="min-w-0"><span className="block text-sm">{n.text || "Box on the frame"}</span><span className="block truncate text-xs text-zinc-500">{targetText(m, n)} {n.tags.map((t) => "#" + t).join(" ")}</span></span></label></li>)}</ul>
      {none && <div role="alert" data-noai className="space-y-1.5 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2.5 text-sm">
        <p className="font-medium text-amber-100">No AI is connected that can do this</p>
        {models.length > 0 ? <ul className="text-xs text-zinc-300">{[...new Set(models.map((x) => x.why ?? "Not available."))].map((w) => <li key={w}>{models.filter((x) => (x.why ?? "Not available.") === w).map((x) => x.label).join(", ")}: {w}</li>)}</ul> : code.length > 0 && <p className="text-xs text-zinc-300">This video is private, and only cloud models are set up. A private video needs a local model.</p>}
        <p className="text-zinc-200">{models.some((x) => /claude/i.test(x.id)) ? "Install Claude Code and log in on the computer that runs the Studio, or add a model" : "Start your local model, or add one"} to studio.config.json (copy studio.config.example.json) and restart the Studio. Until then, copy the notes and paste them into any AI. The direct controls work without an AI.</p>
      </div>}
      {!phone && !none && models.length > 1 && <label className="flex items-center gap-3 text-sm text-zinc-400">Model <Select value={model} onValueChange={setModel}><SelectTrigger size="sm" aria-label="Model" className="w-56"><SelectValue placeholder={`${(usual ?? models[0]).label} (usual)`} /></SelectTrigger><SelectContent position="popper">{models.map((x) => <SelectItem key={x.id} value={x.id} disabled={x.available === false} title={x.why}>{x.label}{x.available === false && " (not available)"}</SelectItem>)}</SelectContent></Select></label>}
      {!none && <p className="text-xs text-zinc-400">One run for all of them. Locked parts stay as they are. The video changes only when you accept.</p>}
      <div className="flex gap-2">{none ? <Button autoFocus data-copy className="h-11 flex-1 sm:h-9" disabled={!ids.length} onClick={() => void st.copyNotes(ids)}>Copy {many(ids.length, "note")}</Button> : <Button autoFocus className="h-11 flex-1 sm:h-9" disabled={busy || !ids.length} onClick={() => void go()}>{busy ? "Sending…" : `Send ${many(ids.length, "note")}`}</Button>}<Button variant="ghost" className="h-11 sm:h-9" onClick={close}>Not yet</Button></div>
    </div>
  );
}

export function Versions({ st }: { st: Studio }) {
  const m = use(st, (s) => s.m)!, view = use(st, (s) => s.view), cur = m.versions.find((v) => v.current), show = (el: HTMLLIElement | null) => { if (el) requestAnimationFrame(() => el.scrollIntoView({ block: "nearest" })); }, back = cur?.parent, jobs = use(st, (s) => s.jobs), fwd = m.versions.filter((v) => v.parent === cur?.id && standing({ m, jobs }, v.id).ok).sort((a, b) => b.n - a.n)[0]?.id, can = useBuilt("current");
  return (
    <Popover>
      <PopoverTrigger asChild><Button variant="ghost" size="sm" data-versions className={cn("num gap-1", view !== cur?.id && "text-amber-300")}>{view}<ChevronDown className="text-zinc-500" /></Button></PopoverTrigger>
      {/* the list scrolls inside the window; Undo and Redo stay at the top, the version on screen is scrolled into view */}
      <PopoverContent data-versionmenu className="flex w-80 max-w-[calc(100vw-1rem)] flex-col p-2" style={{ maxHeight: "min(32rem, calc(var(--radix-popover-content-available-height, 80vh) - 0.5rem))" }} collisionPadding={8}>
        {((back && can) || (fwd && can)) && <div data-undoredo className="mb-1 shrink-0 space-y-0.5 border-b pb-1">
        {back && can && <div><PopoverClose asChild><Button variant="ghost" size="sm" data-undo className="w-full justify-start" onClick={() => void st.makeCurrent(back)}><Undo2 />Undo: go back to {back}</Button></PopoverClose></div>}
        {fwd && can && <div><PopoverClose asChild><Button variant="ghost" size="sm" data-redo className="w-full justify-start" onClick={() => void st.makeCurrent(fwd)}><Redo2 />Redo: go forward to {fwd}</Button></PopoverClose></div>}
        </div>}
        <ul data-versionlist className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{[...m.versions].sort((a, b) => b.n - a.n).map((v) => <li key={v.id} ref={v.id === view ? show : undefined} data-version={v.id} className={cn("flex items-center gap-2 rounded-md px-2 py-1.5", v.id === view && "bg-zinc-800")}><PopoverClose asChild><button className="min-w-0 flex-1 rounded-sm text-left" onClick={() => void st.load(v.id)}><span className="flex items-center gap-1.5 text-sm"><span className="num">{v.id}</span><span className="truncate text-zinc-300">{v.label}</span>{v.current && <span className="flex items-center gap-0.5 text-xs text-emerald-400"><Check className="size-3" />current</span>}</span><span className="block text-xs text-zinc-500">{ago(v.createdAt)}</span></button></PopoverClose>{!v.current && cur && <PopoverClose asChild><Button variant="ghost" size="xs" className="text-zinc-400" onClick={() => { st.player.pause(); st.set({ compare: { a: cur.id, b: v.id } }); }}>Compare</Button></PopoverClose>}{!v.current && v.id === view && can && <PopoverClose asChild><Button variant="secondary" size="xs" onClick={() => void st.makeCurrent(v.id)}>Use this</Button></PopoverClose>}</li>)}</ul>
      </PopoverContent>
    </Popover>
  );
}
/** An older version on screen is for looking only: say so, and offer the way back and the way to make it current (an undo to it). */
export function OldVersion({ st, desk }: { st: Studio; desk?: boolean }) {
  const m = use(st, (s) => s.m), view = use(st, (s) => s.view), cur = m?.versions.find((v) => v.current)?.id, can = useBuilt("current"), jobs = use(st, (s) => s.jobs), at = useMemo(() => (m && view ? standing({ m, jobs }, view) : { ok: true as const }), [m, jobs, view]); // a selector must not return a new object each time
  if (!m || !cur || !view || view === cur) return null;
  const job = at.ok ? undefined : at.job;
  return (
    <div role="status" data-oldversion className={cn("flex items-center gap-2 border-amber-400/30 bg-amber-400/10 text-sm text-amber-100", desk ? "h-10 border-b px-3" : "-mx-1 flex-wrap rounded-lg border px-2.5 py-2")}>
      <span className={cn("min-w-0 flex-1", desk && "truncate")}>You are looking at <b className="num">{view}</b>. <b className="num">{cur}</b> is the current version.{m.editable && desk && " Changes are made on the current version."}</span>
      <Button size="sm" className="shrink-0" data-backtocurrent onClick={() => void st.load(cur)}>Back to {cur}</Button>
      {at.ok ? m.editable && can && <Button size="sm" variant="secondary" className="shrink-0" data-makecurrent onClick={() => void st.makeCurrent(view)}>Make {view} current</Button>
        : <><span data-notaccepted className="shrink-0 rounded-md bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-300">{job ? "Not accepted yet" : "Not accepted"}</span>
          {job && !at.outdated && <Button size="sm" variant="secondary" className="shrink-0" data-tocompare onClick={() => st.openCompare(job)}>Compare</Button>}
          {job && at.outdated && m.editable && <Button size="sm" variant="secondary" className="shrink-0" data-rebuild onClick={() => { void st.jobAct(job.id, "retry"); st.set({ tab: "runs" }); void st.load(cur); }}>Build it again on {cur}</Button>}</>}
    </div>
  );
}
export function SaveState({ st }: { st: Studio }) {
  const s = use(st, (x) => x.save), n = use(st, (x) => x.ops.length), refused = use(st, (x) => x.ops.some((o) => o.error));
  if (n && (s === "offline" || refused)) return <button role="status" data-save="offline" onClick={st.retrySave} className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-rose-300 hover:bg-zinc-800" title="Click to try again"><CloudOff className="size-3.5 shrink-0" /><span><b className="font-medium">Not saved on the server.</b> Kept in this browser.</span></button>;
  return <span role="status" aria-live="polite" data-save={s} className="text-xs text-zinc-500">{s === "saving" ? "Saving…" : s === "saved" ? "Saved" : ""}</span>;
}
