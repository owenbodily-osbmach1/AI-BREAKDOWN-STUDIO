// Plain view of an AI step for the owner: where it ran, what it was asked, what it answered, health flags, sizes, and the raw text behind a click.
// The rules are in shared/aiview.ts (server side); this file only shows them.
import { useEffect, useState } from "react";
import { ArrowRight, Cloud, Copy, Cpu } from "lucide-react";
import { toast } from "sonner";
import type { AiStep, AiStepFull, AiUse, Component, StepFlag } from "@shared/types";
import { modelLabel, whereOf } from "@shared/aiview";
import { api, vurl } from "@/lib/api";
import type { Studio } from "@/lib/store";
import { KindIcon, WhereChip, stepKind } from "@/lib/stepKind";
import { dur, nameOf, ts } from "@/lib/util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Section, Skel } from "./bits";

const n = (x: number) => x.toLocaleString("en-US");
const DOT: Record<StepFlag["level"], string> = { red: "bg-rose-400", amber: "bg-amber-300", green: "bg-emerald-400" };
export const Dot = ({ level, className }: { level: StepFlag["level"]; className?: string }) => <span aria-label={{ red: "problem", amber: "warning", green: "fine" }[level]} className={cn("inline-block size-2 shrink-0 rounded-full", DOT[level], className)} />;

/** A clear colour badge: green for local (no cost), slate blue for Claude in the cloud. */
export function WhereBadge({ model }: { model: string }) {
  const w = whereOf(model);
  return <span data-wherebadge={w.local ? "local" : "cloud"} className={cn("inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium", w.local ? "bg-emerald-500/15 text-emerald-200 ring-1 ring-emerald-400/30" : w.place === "cloud" ? "bg-indigo-500/15 text-indigo-200 ring-1 ring-indigo-400/30" : "bg-zinc-800 text-zinc-300")}>{w.local ? <Cpu className="size-3.5" /> : <Cloud className="size-3.5" />}{w.text}</span>;
}

/** One button per part that the step made: a click selects the part and moves the playhead to its start. */
export function GoTo({ st, parts, fps }: { st: Studio; parts: Component[]; fps: number }) {
  if (!parts.length) return <p data-nopart className="text-xs text-zinc-500">No part on the timeline</p>;
  return <div data-goto className="flex flex-wrap gap-1">{parts.slice(0, 12).map((c) => <Button key={c.id} variant="outline" size="xs" className="max-w-full" onClick={() => { st.set({ sel: [c.id] }); st.player.seek(c.f0); }}><ArrowRight /><span className="truncate">Go to: {nameOf(c)} ({ts(c.f0, fps)})</span></Button>)}{parts.length > 12 && <span className="self-center text-xs text-zinc-500">and {parts.length - 12} more</span>}</div>;
}

/** The plain card. `full` is the loaded step (with its view); until then a skeleton shows. */
export function PlainCard({ st, step, full, parts, fps }: { st: Studio; step: AiStep; full: AiStepFull | null; parts: Component[]; fps: number }) {
  const v = full?.view, kind = stepKind(step, parts);
  return (
    <div data-plain={step.id} className="mt-2 space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
      <div className="flex flex-wrap items-center gap-2"><KindIcon kind={kind} className="size-4" /><span className="text-xs text-zinc-400">{kind.label}</span><span className="text-xs text-zinc-500">·</span><span className="text-sm font-medium">{modelLabel(step.model)}</span><WhereChip model={step.model} /></div>
      <WhereBadge model={step.model} />
      {!full ? <Skel rows={2} /> : <>
        {v?.plain ? <dl data-asked className="grid grid-cols-[76px_1fr] gap-x-2 gap-y-1.5 text-sm"><dt className="text-zinc-400">Asked</dt><dd>{v.plain.asked}</dd><dt className="text-zinc-400">Answered</dt><dd>{v.plain.answered}</dd><dd className="col-span-2 text-xs text-zinc-500">Summary: {v.plain.by}</dd></dl>
          : step.role !== "voice" && <Fold title="The prompt" text={full.promptText || "The prompt was not recorded."} open name="prompt-only" />}
        {!v ? <p className="text-xs text-zinc-500">The health check needs the new server. Restart the Studio to see it.</p> : <div data-health><p className="mb-1 text-xs font-medium text-zinc-300">Health</p>
          {v.flags.length ? <ul className="space-y-1">{v.flags.map((f, i) => <li key={f.id + i} data-flag={f.id} data-level={f.level} className="flex items-baseline gap-2 text-sm"><Dot level={f.level} className="translate-y-[-1px]" /><span>{f.text}{f.id === "checked" && <span className="text-xs text-zinc-500"> (checked by hand)</span>}</span></li>)}</ul>
            : <p className="flex items-center gap-2 text-sm"><Dot level="green" />No problems found.</p>}
        </div>}
        {v && <SizeBar size={v.size} />}
        <div><p className="mb-1 text-xs font-medium text-zinc-300">{step.role === "review" || step.role === "research" ? "Parts it checked" : "Parts it made"}</p><GoTo st={st} parts={parts} fps={fps} /></div>
        {v && step.role !== "voice" && <Fold title="The answer" text={v.answer || "No answer was found."} open name="answer-only" />}
        {v?.thinking && <Fold title={`Its thinking (${n(v.thinking.length)} characters)`} text={v.thinking} name="thinking" />}
        {v?.log && <Fold title={`Log lines from other tools (${n(v.log.length)} characters)`} text={v.log} name="log" />}
        <details data-fulltext className="group rounded-md"><summary className="cursor-pointer text-xs text-zinc-400 select-none hover:text-zinc-200">Show the full text</summary>
          <div className="mt-2 space-y-2">
            {typeof step.params?.promptNote === "string" && <p className="text-xs text-amber-200">{step.params.promptNote as string}</p>}
            <Raw title="The prompt, as the AI got it" text={full.promptText} name="prompt" />
            {full.promptTemplate && <Raw title="The code template it was built from" text={full.promptTemplate} name="template" />}
            <Raw title="Everything it printed (raw)" text={full.outputText || "not recorded"} name="answer" />
          </div>
        </details>
      </>}
    </div>
  );
}
/** "Prompt 3,400 chars · Answer 1,500 chars · Thinking 31,500 · Log 2,200", as one small bar. */
function SizeBar({ size }: { size: { prompt: number; answer: number; thinking: number; log: number } }) {
  const segs = [["Prompt", size.prompt, "bg-sky-400/70"], ["Answer", size.answer, "bg-emerald-400/80"], ["Thinking", size.thinking, "bg-violet-400/60"], ["Log", size.log, "bg-zinc-500"]] as const, all = segs.reduce((a, s) => a + s[1], 0) || 1;
  return <div data-size><div className="flex h-1.5 overflow-hidden rounded-full bg-zinc-800">{segs.map(([k, x, c]) => x > 0 && <span key={k} className={c} style={{ width: `${Math.max(1, (100 * x) / all)}%` }} />)}</div>
    <p className="num mt-1 text-xs text-zinc-400">{segs.filter(([k, x]) => x > 0 || k === "Prompt" || k === "Answer").map(([k, x]) => `${k} ${n(x)}${k === "Prompt" || k === "Answer" ? " chars" : ""}`).join(" · ")}</p></div>;
}
function Fold({ title, text, open, name }: { title: string; text: string; open?: boolean; name: string }) {
  return <details data-fold={name} open={open} className="rounded-md"><summary className="cursor-pointer text-xs font-medium text-zinc-300 select-none">{title}</summary><Raw text={text} name={name} /></details>;
}
function Raw({ title, text, name }: { title?: string; text: string; name: string }) {
  return <div className="mt-1">{title && <p className="mb-1 text-xs text-zinc-400">{title}</p>}<pre data-long={name} className="num max-h-[50vh] overflow-auto rounded-md bg-zinc-950 p-2.5 text-xs leading-[1.55] whitespace-pre-wrap text-zinc-200">{text}</pre><Button variant="ghost" size="xs" className="text-zinc-400" onClick={() => void navigator.clipboard.writeText(text).then(() => toast("Copied"))}><Copy />Copy</Button></div>;
}

/** "AI use": steps per model, local against cloud, time, and the steps with problems. This video or all videos. */
export function AiUseSection({ st, vid, onStep, onModel, model }: { st: Studio; vid: string; onStep: (id: string) => void; onModel: (m: string | null) => void; model: string | null }) {
  const [all, setAll] = useState(false), [u, set] = useState<AiUse | null>(null), [err, setErr] = useState("");
  useEffect(() => { let on = true; set(null); setErr(""); api<AiUse>(all ? "/api/ai-use" : vurl(vid, "/ai-use")).then((x) => on && set(x)).catch((e) => on && setErr((e as Error).message)); return () => { on = false; }; }, [all, vid]);
  const place = (p: string) => u?.models.reduce((a, r) => a + (r.where.place === p ? r.steps : 0), 0) ?? 0, cloud = place("cloud"), other = place("unknown");
  const pct = (x: number) => (u && u.steps ? Math.round((100 * x) / u.steps) : 0);
  return <Section id="aiuse" title="AI use" open>
    <div className="mb-2 flex gap-1" role="radiogroup" aria-label="Which videos">{[["This video", false], ["All videos", true]].map(([l, a]) => <Button key={String(l)} role="radio" aria-checked={all === a} variant={all === a ? "secondary" : "ghost"} size="xs" onClick={() => { setAll(a as boolean); onModel(null); }}>{l as string}</Button>)}</div>
    {err ? <p className="text-xs text-rose-300">The AI use can not be loaded: {err}</p> : !u ? <Skel rows={3} /> : <div data-aiuse={all ? "all" : vid} className="space-y-3">
      <div><div className="flex h-2 overflow-hidden rounded-full bg-zinc-800"><span className="bg-emerald-400/80" style={{ width: `${pct(u.local)}%` }} /><span className="bg-indigo-400/70" style={{ width: `${pct(cloud)}%` }} /></div>
        <p className="mt-1.5 text-sm"><b className="font-medium text-emerald-300">{u.local} local</b> ({pct(u.local)}%) · <b className="font-medium text-indigo-300">{cloud} in the cloud</b> ({pct(cloud)}%){other > 0 && <> · {other} not recorded ({pct(other)}%)</>} · {u.steps} steps · {dur(u.ms)} of AI time</p>
        <p className="text-xs text-zinc-500">Local steps ran on your own machines. Cloud steps ran on the servers of a model provider.{other > 0 && " To say where the others ran, add their models to studio.config.json."}</p></div>
      <table className="w-full text-sm"><thead><tr className="text-left text-xs text-zinc-500"><th className="font-normal">Model</th><th className="font-normal">Where</th><th className="text-right font-normal">Steps</th><th className="text-right font-normal">Time</th></tr></thead>
        <tbody>{u.models.map((r) => <tr key={r.model} data-aimodel={r.model} aria-selected={model === r.model} onClick={() => !all && onModel(model === r.model ? null : r.model)} className={cn("border-t border-zinc-800/70", !all && "cursor-pointer hover:bg-zinc-800/50", model === r.model && "bg-sky-400/10")}>
          <td className="py-1 pr-2">{modelLabel(r.model)}</td><td className="py-1 pr-2"><WhereChip model={r.model} /> <span className="text-xs text-zinc-500">{r.where.local ? r.where.short : ""}</span></td><td className="num py-1 text-right">{r.steps}</td><td className="num py-1 text-right text-zinc-400">{dur(r.ms)}</td></tr>)}</tbody></table>
      {!all && <p className="text-xs text-zinc-500">{model ? `The list below shows only ${modelLabel(model)}. Click the row again to show all.` : "Click a model to show only its steps below."}</p>}
      <div><p className="mb-1 text-xs font-medium text-zinc-300">Steps with problems ({u.flagged.length})</p>
        {u.flagged.length === 0 ? <p className="flex items-center gap-2 text-sm"><Dot level="green" />No problems found.</p> : <ul className="space-y-0.5">{u.flagged.map((f) => <li key={f.id}>
          {f.video === vid ? <button data-flagged={f.id} onClick={() => onStep(f.id)} className="flex w-full items-baseline gap-2 rounded-md px-1.5 py-1 text-left text-sm hover:bg-zinc-800/60"><FlagRow f={f} showVideo={all} /></button>
            : <a data-flagged={f.id} href={`#/v/${f.video}`} className="flex w-full items-baseline gap-2 rounded-md px-1.5 py-1 text-left text-sm hover:bg-zinc-800/60"><FlagRow f={f} showVideo={all} /></a>}
        </li>)}</ul>}
      </div>
    </div>}
  </Section>;
}
const FlagRow = ({ f, showVideo }: { f: AiUse["flagged"][number]; showVideo: boolean }) => <><Dot level={f.level} className="translate-y-[-1px]" /><span className="min-w-0 flex-1"><span className="block truncate">{f.title}</span><span className="block text-xs text-zinc-400">{f.flags[0].text}{f.flags.length > 1 ? ` (+${f.flags.length - 1} more)` : ""}</span></span><span className="shrink-0 text-xs text-zinc-500">{showVideo ? `${f.video} · ` : ""}{modelLabel(f.model)}</span></>;
