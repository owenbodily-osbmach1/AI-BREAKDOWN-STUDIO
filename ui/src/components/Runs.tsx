import { useEffect, useRef, useState } from "react";
import { Bell, Check, CircleDashed, Hourglass, LoaderCircle, TriangleAlert, X } from "lucide-react";
import type { Job } from "@shared/types";
import { isActive, nextAction, toCompare, use, type Studio } from "@/lib/store";
import { ago, dur, many } from "@/lib/util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Empty, useTick } from "./bits";
import { toast } from "sonner";
import type { Note } from "@shared/types";
import { api } from "@/lib/api";
import { Textarea } from "@/components/ui/textarea";

const KINDS: Record<Job["kind"], string> = { edit: "Direct change", takes: "New voice takes", notes: "Your notes", picture: "Picture change", experiment: "Model test", newvideo: "New video" };
const WORD: Record<Job["state"], [string, string]> = { queued: ["Waiting to start", "text-zinc-400"], working: ["Working", "text-violet-300"], needs_owner: ["Waits for your yes", "text-amber-300"], rendering: ["Rendering", "text-violet-300"], ready: ["Ready", "text-sky-300"], accepted: ["Accepted", "text-emerald-400"], rejected: ["Rejected", "text-zinc-400"], failed: ["Failed", "text-rose-300"], cancelled: ["Stopped", "text-zinc-400"] };
const SI = { todo: <CircleDashed aria-label="To do" className="size-3.5 text-zinc-600" />, doing: <LoaderCircle aria-label="Working" className="size-3.5 animate-spin text-violet-400" />, done: <Check aria-label="Done" className="size-3.5 text-emerald-400" />, failed: <X aria-label="Failed" className="size-3.5 text-rose-400" />, waiting: <Hourglass aria-label="Waiting" className="size-3.5 text-amber-300" /> };

export function RunsTab({ st }: { st: Studio }) {
  const jobs = use(st, (s) => s.jobs), live = use(st, (s) => s.live), [perm, setPerm] = useState(() => ("Notification" in window ? Notification.permission : "denied")); useTick(jobs.some(isActive));
  return (
    <div className="space-y-3">
      {!live && <p role="status" className="text-xs text-amber-300">The live connection is lost. The page tries again by itself.</p>}
      {jobs.length === 0 && <Empty>No runs yet. When you send notes or apply a change, you can watch it here.</Empty>}
      {jobs.map((j, i) => <Card key={j.id} st={st} j={j} open={i === 0 || isActive(j) || toCompare(j)} />)}
      {jobs.some(isActive) && perm === "default" && <Button variant="ghost" size="sm" className="text-zinc-400" onClick={() => void Notification.requestPermission().then(setPerm)}><Bell />Tell me when it is ready</Button>}
    </div>
  );
}
function Card({ st, j, open }: { st: Studio; j: Job; open: boolean }) {
  const notes = use(st, (s) => s.notes), m = use(st, (s) => s.m)!, main = use(st, nextAction), extra = use(st, (s) => s.logs[j.id]), [on, set] = useState(open), [log, setLog] = useState(false), [big, setBig] = useState<number | null>(null), box = useRef<HTMLPreElement>(null);
  useEffect(() => { if (open) set(true); }, [open]);
  const lines = extra && extra.length > j.log.length ? extra : j.log, active = isActive(j), cur = m.versions.find((v) => v.current)?.id, old = toCompare(j) && cur && j.base !== cur;
  // an accepted run whose version is no longer in the line of the current version was undone
  const undone = j.state === "accepted" && !!j.result && !!cur && !(() => { const seen = new Set<string>(); for (let v = m.versions.find((x) => x.id === cur); v && !seen.has(v.id); v = m.versions.find((x) => x.id === v!.parent)) seen.add(v.id); return seen; })().has(j.result), word = undone ? ["Undone", "text-amber-300"] : WORD[j.state]; useEffect(() => { box.current?.scrollTo({ top: 1e6 }); }, [lines.length, log]);
  // notes the AI asked about: its last word on the note is the question, and only their reply answers it
  // notes that the AI could not build apart: one change, one answer
  const tied = [...new Map(j.changes.filter((c) => (c.noteIds?.length ?? 0) > 1).map((c) => [c.noteIds!.join(), c.noteIds!])).values()];
  const oneLine = (t: string) => (t.length > 90 ? t.slice(0, 89) + "…" : t).replace(/\s+/g, " ");
  // "Build it again" found a setting that the newer version changed too: The owner chooses (server/jobs.ts CLASH)
  const clash = j.state === "needs_owner" && j.steps.some((x) => x.name === "Choose a setting" && x.state === "waiting");
  const asked = j.kind === "notes" && j.state === "needs_owner" ? notes.filter((n) => j.noteIds.includes(n.id) && n.replies.at(-1)?.by === "ai") : [];
  const t = (Date.parse(active ? new Date().toISOString() : j.updatedAt) - Date.parse(j.createdAt)) || 0, act = (a: "stop" | "continue" | "retry") => { void st.jobAct(j.id, a); if (a === "retry") keep(); };
  // after Try again the card grows and moves to the top of the list; keep its header on the screen so the owner sees which run it is
  const card = useRef<HTMLElement>(null), keep = () => { for (const ms of [50, 300, 800]) setTimeout(() => card.current?.scrollIntoView({ block: "start", behavior: "auto" }), ms); };
  return (
    <article ref={card} data-job={j.id} data-state={j.state} className="rounded-xl border">
      <button aria-expanded={on} onClick={() => set(!on)} className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left hover:bg-zinc-800/40"><span className="min-w-0 flex-1"><span className="block text-sm font-medium">{KINDS[j.kind]}{j.noteIds.length ? ` (${j.noteIds.length})` : ""}</span><span className="text-xs text-zinc-400">{j.base}{j.result ? ` → ${j.result}` : ""} · {ago(j.createdAt)}{t > 500 ? ` · ${dur(t)}` : ""}</span></span><span data-word className={cn("text-xs", word[1])}>{word[0]}</span></button>
      {on && <div className="space-y-3 px-3 pb-3">
        {j.steps.length > 0 && <ul className="space-y-1.5">{j.steps.map((s, i) => { const n = notes.find((x) => x.id === s.noteId); return <li key={i} className="flex items-start gap-2 text-sm"><span className="mt-[3px]">{SI[s.state]}</span><span className={cn("min-w-0 flex-1", s.state === "todo" && "text-zinc-500")}><span className="line-clamp-1">{s.name}</span>{s.detail && <span className="block text-xs text-zinc-400">{s.detail}</span>}{n && s.state === "failed" && <span className="block text-xs text-zinc-400">Note: {n.text}</span>}</span>{s.ms !== undefined && <span className="num text-xs text-zinc-500">{dur(s.ms)}</span>}</li>; })}</ul>}
        {j.state === "needs_owner" && <div data-stills className="space-y-2 rounded-lg bg-amber-400/10 p-2.5">
          <p className="text-sm">{j.question ?? "Is this the right direction?"}</p>
          {j.stills && j.stills.length > 0 && <div className="flex gap-2">{j.stills.map((_, i) => <button key={i} onClick={() => setBig(big === i ? null : i)} aria-label={`Still ${i + 1}`} className={cn("overflow-hidden rounded-md", big !== null && big !== i && "hidden")}><img alt={`Still ${i + 1} of the new picture`} src={`/api/jobs/${j.id}/stills/${i}.jpg`} className={big === i ? "max-h-[440px]" : "h-40"} /></button>)}</div>}
          {asked.length > 0 ? <Answer st={st} j={j} asked={asked} main={main === "answer"} stop={() => act("stop")} /> : clash ? <div data-clash className="flex flex-wrap gap-2"><Button size="sm" onClick={() => void st.jobAct(j.id, "continue", { keep: "current" })}>Keep what {j.base} has</Button><Button size="sm" variant="secondary" onClick={() => void st.jobAct(j.id, "continue", { keep: "run" })}>Use this run's value</Button><Button size="sm" variant="ghost" onClick={() => act("stop")}>Stop</Button></div> : <div className="flex gap-2"><Button size="sm" variant={main === "answer" ? "default" : "secondary"} onClick={() => act("continue")}>Continue</Button><Button size="sm" variant="ghost" onClick={() => act("stop")}>Stop</Button></div>}</div>}
        {j.error && <p role="alert" className="flex gap-1.5 text-sm text-rose-300"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" />{j.error}</p>}
        {j.state === "ready" && !!j.result && !j.changes.length && <p className="text-sm text-zinc-400">{j.result} looks and sounds the same as {j.base}. Nothing changed, so there is nothing to accept.</p>}
        {tied.map((ids) => <div key={ids.join()} data-together={ids.join(" ")} className="rounded-md bg-zinc-800/60 px-2.5 py-2 text-xs text-zinc-300"><p>The AI could not make these {ids.length} notes apart, so they are one change. One answer in Compare counts for all of them:</p><ul className="mt-1 list-disc pl-4 text-zinc-400">{ids.map((id) => <li key={id}>{oneLine(notes.find((x) => x.id === id)?.text ?? "a deleted note")}</li>)}</ul></div>)}
        {old && <p className="text-xs text-amber-300">Made from {j.base}, but {cur} is the current version now. To keep it, build it again on {cur}.</p>}
        {undone && <p data-undonerun className="text-xs text-amber-300">You undid this change: {j.result} is not in the version on screen ({cur}).</p>}
        <div className="flex flex-wrap items-center gap-2">
          {toCompare(j) && <Button size="sm" variant={main === "compare" ? "outline" : "secondary"} onClick={() => st.openCompare(j)}>Compare {j.base} → {j.result}</Button>}
          {j.state === "failed" && <Button size="sm" variant="secondary" onClick={() => act("retry")}>Try again</Button>}
          {j.state === "rejected" && j.kind === "notes" && <Button size="sm" variant="secondary" data-retry title="The AI tries again and reads your reason" onClick={() => act("retry")}>Try again</Button>}
          {old && <Button size="sm" variant="secondary" data-retry onClick={() => act("retry")}>Build it again on {cur}</Button>}
          {active && j.state !== "needs_owner" && <Button size="sm" variant="outline" onClick={() => act("stop")}>Stop</Button>}
          {lines.length > 0 && <Button size="sm" variant="ghost" className="text-zinc-400" aria-expanded={log} onClick={() => setLog(!log)}>{log ? "Hide the log" : "Show the log"}</Button>}
          {j.changes.some((c) => c.decision) && <span className="text-xs text-zinc-400">{many(j.changes.filter((c) => c.decision === "accepted").length, "change")} accepted, {j.changes.filter((c) => c.decision === "rejected").length} rejected</span>}
        </div>
        {log && <pre ref={box} data-log className="num max-h-56 overflow-auto rounded-md bg-zinc-950 p-2.5 text-xs whitespace-pre-wrap text-zinc-300">{lines.join("\n")}</pre>}
      </div>}
    </article>
  );
}

/** The AI asked about a note: they write the answer here, it goes on the note as their reply, then the run goes on. */
function Answer({ st, j, asked, main, stop }: { st: Studio; j: Job; asked: Note[]; main: boolean; stop: () => void }) {
  const [text, setText] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false), ready = asked.every((n) => text[n.id]?.trim());
  const go = async () => { setBusy(true); try { for (const n of asked) await api<Note>(`/api/notes/${n.id}/replies`, "POST", { text: text[n.id].trim() }); await st.jobAct(j.id, "continue"); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } };
  return <div data-answer className="space-y-2">
    {asked.map((n) => <label key={n.id} className="block space-y-1"><span className="block text-xs text-zinc-400">{asked.length > 1 ? `Your answer about “${n.text.slice(0, 60)}”` : "Your answer"}</span><Textarea aria-label="Your answer" value={text[n.id] ?? ""} onChange={(e) => setText({ ...text, [n.id]: e.target.value })} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey && ready) { e.preventDefault(); void go(); } }} className="min-h-14 text-sm" /></label>)}
    <div className="flex gap-2"><Button size="sm" variant={main ? "default" : "secondary"} disabled={!ready || busy} onClick={() => void go()}>Answer and go on</Button><Button size="sm" variant="ghost" onClick={stop}>Stop</Button></div>
  </div>;
}
