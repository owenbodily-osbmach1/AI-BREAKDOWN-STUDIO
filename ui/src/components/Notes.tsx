import { useEffect, useRef, useState } from "react";
import { Bookmark, Copy, Crop, Lock, Mic, Pencil, Reply, Trash2, X } from "lucide-react";
import type { Note, Rule } from "@shared/types";
import { toast } from "sonner";
import { api, useBuilt } from "@/lib/api";
import { TAGS, readTags, unsent, use, type Studio } from "@/lib/store";
import { many, nameOf, spanText, targetText, tc, ts } from "@/lib/util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Empty, Kbd, Section, STATUS, StatusIcon, Tip } from "./bits";

// ---------------- dictation: hold V or the button; the audio goes only to the local server
export type MicState = "off" | "on" | "busy";
let rec: { r: MediaRecorder; s: MediaStream; ctx: AudioContext } | null = null, wantStop = false;
const micSubs = new Set<(s: MicState, level: number) => void>(); let micState: MicState = "off";
const mic = (s: MicState, level = 0) => { micState = s; micSubs.forEach((f) => f(s, level)); };
export async function micDown(st: Studio) {
  if (micState !== "off") return; wantStop = false; st.openDraft(); mic("on");
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true } }), r = new MediaRecorder(s), ctx = new AudioContext(), an = ctx.createAnalyser(), buf = new Uint8Array(128), chunks: Blob[] = [];
    ctx.createMediaStreamSource(s).connect(an); rec = { r, s, ctx };
    const meter = () => { if (micState !== "on") return; an.getByteTimeDomainData(buf); mic("on", Math.min(1, Math.max(...buf.map((v) => Math.abs(v - 128))) / 70)); requestAnimationFrame(meter); }; meter();
    r.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    r.onstop = async () => {
      s.getTracks().forEach((t) => t.stop()); void ctx.close(); rec = null; mic("busy");
      try { const { text } = await api<{ text: string }>("/api/dictate", "POST", undefined, new Blob(chunks, { type: r.mimeType })); const said = text.replace(/\b(?:hash)?tag (voice|timing|text|three d|3d|camera|music|idea|fact|cut)\b/gi, (_, t) => "#" + t.toLowerCase().replace("three d", "3d")).trim(), d = st.s.draft; if (said && d) { st.patchDraft({ text: (d.text.trim() ? d.text.trim() + " " : "") + said }); dispatchEvent(new CustomEvent("studio:dictated")); } else if (!said) toast("No words were heard. Try again, closer to the microphone."); }
      catch (e) { toast.error("The speech was not turned into text", { description: (e as Error).message }); } finally { mic("off"); }
    };
    r.start(); if (wantStop) micUp();
  } catch { mic("off"); toast.error("The microphone is not available", { description: "Allow it in the browser, or type the note." }); }
}
export function micUp() { wantStop = true; if (rec?.r.state === "recording") rec.r.stop(); }
export function useMic() { const [v, set] = useState<{ s: MicState; level: number }>({ s: micState, level: 0 }); useEffect(() => { const f = (s: MicState, level: number) => set({ s, level }); micSubs.add(f); return () => { micSubs.delete(f); }; }, []); return v; }
export function MicButton({ st, big }: { st: Studio; big?: boolean }) {
  const { s, level } = useMic(), ok = useBuilt("dictate");
  return <Tip text={ok ? "Hold to talk (V)" : "Speech is not built yet"}><button type="button" disabled={!ok} aria-label="Hold to talk" onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); void micDown(st); }} onPointerUp={micUp} onPointerCancel={micUp} onContextMenu={(e) => e.preventDefault()} className={cn("relative flex shrink-0 touch-none items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 disabled:opacity-40", big ? "size-11" : "size-7", s === "on" && "bg-rose-500 text-white hover:text-white")} style={s === "on" ? { boxShadow: `0 0 0 ${2 + level * 8}px rgb(244 63 94 / .3)` } : undefined}><Mic className={big ? "size-5" : "size-4"} /></button></Tip>;
}
/** After dictation: save by itself after 1.5 s unless they type, talk or click. */
export function useAutoSave(st: Studio) {
  const [soon, set] = useState(false), t = useRef<any>(0);
  useEffect(() => { const stop = () => { clearTimeout(t.current); set(false); }, go = () => { stop(); set(true); t.current = setTimeout(() => { set(false); if (st.saveDraft(true)) toast("Note saved", { action: { label: "Undo", onClick: st.undo } }); }, 1500); }; addEventListener("studio:dictated", go); addEventListener("keydown", stop, true); addEventListener("pointerdown", stop, true); return () => { stop(); removeEventListener("studio:dictated", go); removeEventListener("keydown", stop, true); removeEventListener("pointerdown", stop, true); }; }, [st]);
  return soon;
}

// ---------------- the note box
export function Composer({ st }: { st: Studio }) {
  const d = use(st, (s) => s.draft), m = use(st, (s) => s.m)!, box = useRef<HTMLTextAreaElement>(null), soon = useAutoSave(st), { s: mc } = useMic(), opened = d ? d.frame : -1;
  useEffect(() => { if (opened >= 0) { const el = box.current; el?.focus(); el?.setSelectionRange(el.value.length, el.value.length); } }, [opened, d?.targets, d?.range, d?.box]);
  if (!d) return <button data-newnote onClick={() => st.openDraft()} className="flex h-11 w-full items-center justify-between rounded-lg border border-zinc-700 bg-zinc-950/40 px-3 text-left text-sm text-zinc-400 hover:border-zinc-500 hover:text-zinc-200"><span>Note this moment</span><span className="flex items-center gap-1.5 text-xs"><Kbd>N</Kbd> or hold <Kbd>V</Kbd> to talk</span></button>;
  const tags = [...new Set([...d.tags, ...readTags(d.text).tags])];
  const key = (e: React.KeyboardEvent) => {
    e.stopPropagation(); if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") { e.preventDefault(); st.saveDraft(!e.shiftKey); } else if (e.key === "Escape") { e.preventDefault(); st.cancelDraft(); }
    else if (e.altKey && /^Digit[1-6]$/.test(e.code)) { e.preventDefault(); st.toggleTag(TAGS[+e.code[5] - 1]); } else if ((e.ctrlKey || e.metaKey) && e.key === "z" && !d.text) { e.preventDefault(); st.undo(); }
  };
  return (
    <div data-composer className="rounded-xl border border-sky-400/60 bg-zinc-950/50 p-2.5">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="num text-zinc-300">{tc(d.frame, m.fps)}</span><span className="num text-zinc-500">frame {d.frame}</span>
        <About st={st} />
        {d.range && d.targets.length > 0 ? <Chip data-rangechip onX={() => { st.patchDraft({ range: null }); st.set({ range: null, rangeIn: null }); }} x="Remove the range">{spanText(d.range[0], d.range[1], m.fps)}</Chip> : null}
        {d.box && <Chip onX={() => st.patchDraft({ box: undefined })} x="Remove the box"><Crop className="mr-1 inline size-3" />Box on the frame</Chip>}
      </div>
      <Textarea ref={box} value={d.text} onChange={(e) => st.patchDraft({ text: e.target.value })} onKeyDown={key} placeholder={mc === "on" ? "Listening…" : mc === "busy" ? "Turning speech into text…" : "What is wrong here?"} aria-label="Note" className="mt-2 min-h-[52px] border-0 bg-transparent px-0.5 py-0 text-base shadow-none focus-visible:ring-0 focus-visible:outline-none md:text-base dark:bg-transparent" />
      <div className="mt-1 flex flex-wrap items-center gap-1" role="group" aria-label="Tags">
        {[...TAGS, "idea"].map((t, i) => <button key={t} aria-pressed={tags.includes(t)} title={i < 6 ? `Alt+${i + 1}` : "Parked, not sent as a fix"} onClick={() => { st.toggleTag(t); box.current?.focus(); }} className={cn("h-6 rounded-md px-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200", tags.includes(t) && "bg-sky-400/15 text-sky-300")}>#{t}</button>)}
        <span className="flex-1" /><MicButton st={st} />
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 border-t border-zinc-800 pt-2 text-xs text-zinc-400">
        <span aria-live="polite">{soon ? "Saves in a moment. Type or talk to add more." : <><Kbd>Shift</Kbd> <Kbd>Enter</Kbd> save and stay · <Kbd>Esc</Kbd> cancel</>}</span>
        <Button size="sm" onClick={() => st.saveDraft(true)}>Save and play <Kbd className="border-sky-800/40 bg-sky-700/30 text-zinc-950">Enter</Kbd></Button>
      </div>
    </div>
  );
}
/** What the note is about. Always on screen, and they can change it here: a part that is on at this frame, this moment, or the whole video. */
export function About({ st, big }: { st: Studio; big?: boolean }) {
  const d = use(st, (s) => s.draft), m = use(st, (s) => s.m)!; if (!d) return null;
  const parts = st.partsAt(d.frame), extra = d.targets.filter((t) => !parts.some((c) => c.id === t)).map(st.comp).filter((c): c is NonNullable<typeof c> => !!c), [a, b] = st.span(d.targets, d.range, d.frame);
  const value = d.targets.length > 1 ? "many" : d.targets.length ? d.targets[0] : d.range ? "moment" : "whole";
  return <label className={cn("inline-flex max-w-full min-w-0 items-center gap-1.5", big ? "text-sm" : "text-xs")}><span className="shrink-0 text-zinc-400">About</span>
    <select data-about aria-label="What the note is about" value={value} onChange={(e) => { st.about(e.target.value); }} onKeyDown={(e) => e.stopPropagation()} className={cn("min-w-0 max-w-full truncate rounded-md border border-zinc-700 bg-zinc-900 px-1.5 text-zinc-100", big ? "h-10 text-[16px]" : "h-6")}>
      {value === "many" && <option value="many">{d.targets.length} parts</option>}
      {[...extra, ...parts].map((c) => <option key={c.id} value={c.id}>{nameOf(c)}</option>)}
      <option value="moment">This moment, {spanText(...(d.range && !d.targets.length ? d.range : [Math.max(0, d.frame - m.fps), Math.min(m.frames, d.frame + 2 * m.fps)]) as [number, number], m.fps)}</option>
      <option value="whole">Whole video</option>
    </select>{value !== "many" && value !== "moment" && value !== "whole" && <span className="num hidden shrink-0 text-zinc-500 sm:inline">{spanText(a, b, m.fps)}</span>}</label>;
}
const Chip = ({ children, onX, x, ...r }: { children: React.ReactNode; onX: () => void; x: string } & Record<string, unknown>) => <span {...r} className="inline-flex max-w-full items-center gap-1 rounded-md bg-zinc-800 py-0.5 pr-0.5 pl-2"><span className="truncate">{children}</span><button aria-label={x} title={x} onClick={onX} className="rounded-sm p-0.5 text-zinc-400 hover:text-zinc-100"><X className="size-3" /></button></span>;

// ---------------- the list
export function NotesTab({ st, phone }: { st: Studio; phone?: boolean }) {
  const notes = use(st, (s) => s.notes), locks = use(st, (s) => s.locks), m = use(st, (s) => s.m)!, sendOk = useBuilt("send"), un = unsent({ notes });
  const groups: [string, Note[], boolean][] = [["Not sent", un, true], ["With the AI", notes.filter((n) => ["queued", "working"].includes(n.status)), true], ["Ready for you", notes.filter((n) => ["ready", "failed", "rejected"].includes(n.status)), true], ["Ideas", notes.filter((n) => n.status === "parked"), true], ["Done", notes.filter((n) => ["accepted", "closed"].includes(n.status)), false]];
  return (
    <div className="space-y-4">
      {!phone && <Composer st={st} />}
      {notes.length === 0 && !phone && <Empty>Press <Kbd>N</Kbd> to note this moment, or hold <Kbd>V</Kbd> to talk. <Kbd>A</Kbd> approves and locks a part.</Empty>}
      {notes.length === 0 && phone && <Empty>No notes yet.</Empty>}
      <div>{groups.filter((g) => g[1].length).map(([t, list, open]) => <Section key={t} title={`${t} (${list.length})`} open={open} right={t === "Not sent" && sendOk ? <Tip text="Copy as plain text for your AI"><Button variant="ghost" size="xs" className="text-zinc-400" onClick={() => void st.copyNotes()}><Copy />Copy notes for AI</Button></Tip> : undefined}><ul className="space-y-1">{list.map((n) => <Item key={n.id} st={st} n={n} />)}</ul></Section>)}
        {locks.length > 0 && <Section title={`Approved and locked (${locks.length})`} open={locks.length < 5}><ul className="space-y-0.5">{locks.map((l) => { const c = m.components.find((x) => x.id === l.target); return <li key={l.id} className="group flex h-8 items-center gap-2 rounded-md px-2 text-sm hover:bg-zinc-800/60"><Lock className="size-3.5 shrink-0 text-emerald-400" /><button className="num w-9 shrink-0 text-left text-xs text-zinc-400" onClick={() => st.player.seek(l.f0)}>{ts(l.f0, m.fps)}</button><span className="min-w-0 flex-1 truncate">{c ? nameOf(c) : `${l.kind === "audio" ? "Sound" : "Picture"} ${spanText(l.f0, l.f1, m.fps)}`}</span><Button variant="ghost" size="xs" className="text-zinc-400" onClick={() => st.unlock([l.id])}>Unlock</Button></li>; })}</ul></Section>}
      </div>
    </div>
  );
}
function Item({ st, n }: { st: Studio; n: Note }) {
  const m = use(st, (s) => s.m)!, open = use(st, (s) => s.openNote === n.id), view = use(st, (s) => s.view), bad = use(st, (s) => s.ops.some((o) => o.id === n.id)), undoneIn = use(st, (s) => { const j = n.jobId ? s.jobs.find((x) => x.id === n.jobId) : undefined; return n.status === "draft" && j?.state === "accepted" && j.result && j.result !== s.m?.versions.find((v) => v.current)?.id ? j.result : null; }), rulesOk = useBuilt("rules"), [edit, setEdit] = useState<string | null>(null), li = useRef<HTMLLIElement>(null);
  useEffect(() => { if (open) li.current?.scrollIntoView({ block: "nearest" }); }, [open]);
  const pick = () => { st.set({ openNote: open ? null : n.id }); if (!open) { st.player.pause(); st.player.seek(n.frame); } };
  const rule = async () => { try { await api<Rule[]>("/api/rules", "POST", { text: n.text, fromNote: n.id }); toast("Now a rule", { description: "It goes into every later prompt.", action: { label: "See rules", onClick: () => st.set({ sheet: "rules" }) } }); } catch (e) { toast.error((e as Error).message); } };
  return (
    <li ref={li} data-noteid={n.id} className={cn("rounded-md", open && "bg-zinc-800/50")}>
      <button onClick={pick} aria-expanded={open} className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-zinc-800/60">
        <Tip text={STATUS[n.status].word} side="left"><span className="mt-[3px]"><StatusIcon s={n.status} /></span></Tip><span className="num mt-px w-9 shrink-0 text-xs leading-5 text-zinc-400">{ts(n.frame, m.fps)}</span>
        <span className="min-w-0 flex-1"><span className={cn("block text-sm", !open && "line-clamp-2")}>{n.text || <i className="text-zinc-400">Box on the frame</i>}</span><span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-zinc-500"><span className="truncate">{targetText(m, n)}</span>{n.tags.map((t) => <span key={t}>#{t}</span>)}{n.version !== view && <span className="text-amber-300/90">from {n.version}</span>}{n.replies.length > 0 && !open && <span>{many(n.replies.length, "reply", "replies")}</span>}{bad && <span className="text-amber-300">in this browser only</span>}</span>{undoneIn && <span data-undone className="mt-1 block text-xs text-amber-300/90">You undid this change. It is in {undoneIn}, not in the version on screen. The note is open again.</span>}</span>
      </button>
      {open && (
        <div className="space-y-2 pr-2 pb-2 pl-[70px]">
          {n.box && !n.id.startsWith("local-") && <img alt="The frame with your box" src={`/api/notes/${n.id}/frame.jpg`} className="max-h-44 rounded-md border" onError={(e) => { e.currentTarget.hidden = true; }} />}
          {n.replies.map((r, i) => <p key={i} className={cn("border-l-2 pl-2 text-sm", r.by === "ai" ? "border-violet-400/70" : "border-zinc-600")}><span className="mr-1.5 text-xs text-zinc-500">{r.by === "ai" ? "AI" : "You"}</span>{r.text}</p>)}
          {edit !== null ? <Textarea autoFocus aria-label="Change the note" value={edit} onChange={(e) => setEdit(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (edit.trim()) st.patchNote(n, { text: edit.trim() }); setEdit(null); } if (e.key === "Escape") setEdit(null); }} className="min-h-12" /> : n.status !== "draft" && <ReplyBox st={st} n={n} />}
          <div className="-ml-2 flex flex-wrap">
            {n.status === "draft" && edit === null && <Button variant="ghost" size="xs" className="text-zinc-400" onClick={() => setEdit(n.text)}><Pencil />Edit</Button>}
            {n.status === "parked" && <Button variant="ghost" size="xs" className="text-zinc-400" onClick={() => st.patchNote(n, { status: "draft", tags: n.tags.filter((t) => t !== "idea") })}>Turn into a fix</Button>}
            {rulesOk && n.text && <Tip text="Put this in every later prompt"><Button variant="ghost" size="xs" className="text-zinc-400" onClick={rule}><Bookmark />Make this a rule</Button></Tip>}
            {["ready", "failed", "rejected", "accepted"].includes(n.status) && <Button variant="ghost" size="xs" className="text-zinc-400" onClick={() => st.patchNote(n, { status: "closed" })}>Close</Button>}
            <Button variant="ghost" size="xs" className="text-zinc-400" onClick={() => st.remove(n)}><Trash2 />Delete</Button>
          </div>
        </div>
      )}
    </li>
  );
}
function ReplyBox({ st, n }: { st: Studio; n: Note }) {
  const [t, set] = useState(""), r = useRef<HTMLInputElement>(null);
  useEffect(() => { const f = () => r.current?.focus(); addEventListener("studio:reply", f); return () => removeEventListener("studio:reply", f); }, []);
  return <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); st.reply(n, t); set(""); }}><input ref={r} value={t} onChange={(e) => set(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") e.currentTarget.blur(); }} placeholder="Reply. It goes with the next send." aria-label="Reply" className="h-8 min-w-0 flex-1 rounded-md border border-zinc-700 bg-transparent px-2 text-sm placeholder:text-zinc-500" /><Button type="submit" variant="secondary" size="icon" aria-label="Send the reply" disabled={!t.trim()}><Reply /></Button></form>;
}
