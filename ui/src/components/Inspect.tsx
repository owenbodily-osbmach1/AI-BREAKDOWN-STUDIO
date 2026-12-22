import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Maximize2, Minimize2, StickyNote, X } from "lucide-react";
import { toast } from "sonner";
import type { AiStep, AiStepFull, AiUse, Component, RecipeRow } from "@shared/types";
import { modelLabel } from "@shared/aiview";
import { KindIcon, WhereChip, stepKind } from "@/lib/stepKind";
import { AiUseSection, Dot, PlainCard } from "./AiPlain";
import { modelName } from "@shared/models";
import { api, ApiError, fileUrl, vurl } from "@/lib/api";
import { canChange, use, type Studio } from "@/lib/store";
import { big, dur, KIND, spanText, ts } from "@/lib/util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Controls, Sound } from "./Controls";
import { Decide, useModels } from "./Decide";
import { Empty, HowMark, Section, Skel, Tip, Value } from "./bits";

const SCOPE: Record<AiStep["scope"], string> = { video: "shared by the whole video", file: "shared by one file", part: "only for this part" };
const ROLE: Record<AiStep["role"], string> = { script: "Script", research: "Research", voice: "Voice", "3d": "3D", code: "Code", edit: "Edit", review: "Review", fix: "Fix", other: "Other" };
const words = (k: string) => { const s = k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase().replace(/ px$/, "").replace(/ s$/, " (s)"); return s[0].toUpperCase() + s.slice(1); };
const steps = new Map<string, Promise<AiStepFull>>();
const getStep = (id: string) => { let p = steps.get(id); if (!p) { p = api<AiStepFull>(`/api/steps/${encodeURIComponent(id)}`); p.catch(() => steps.delete(id)); steps.set(id, p); } return p; };

export function InspectTab({ st, readOnly }: { st: Studio; readOnly?: boolean }) {
  const m = use(st, (s) => s.m)!, sel = use(st, (s) => s.sel), focus = use(st, (s) => s.focus), cs = sel.map((id) => m.components.find((c) => c.id === id)).filter((c): c is Component => !!c), c = cs.at(-1);
  return (
    <div data-inspect={c?.id ?? "recipe"}>
      <div className="flex items-start gap-2 pb-3">
        <div className="min-w-0 flex-1">{c ? <><p className="text-xs text-zinc-400">{KIND[c.kind]}{c.line ? ` · line ${c.line}` : ""} · <span className="num">{spanText(c.f0, c.f1, m.fps)}</span>{cs.length > 1 && ` · the last of ${cs.length} parts you picked`}</p><h2 className="mt-0.5 line-clamp-3 text-base font-medium whitespace-pre-line">{c.text ?? c.label}</h2></> : <><h2 className="text-base font-medium">Recipe of the whole video</h2><p className="mt-0.5 text-xs text-zinc-400">Click a part on the timeline to see how it was made.</p></>}</div>
        {!readOnly && <><Tip text={focus ? "Small again (F)" : "Full width (F)"}><Button variant="ghost" size="icon-sm" className="text-zinc-400" aria-label={focus ? "Make this panel small" : "Make this panel wide"} onClick={() => st.set({ focus: !focus })}>{focus ? <Minimize2 /> : <Maximize2 />}</Button></Tip>{c && <Tip text="Back to the recipe (Esc)"><Button variant="ghost" size="icon-sm" className="text-zinc-400" aria-label="Back to the recipe" onClick={() => st.set({ sel: [] })}><X /></Button></Tip>}</>}
      </div>
      {c ? <Part key={c.id} st={st} c={c} readOnly={readOnly} /> : <Recipe st={st} readOnly={readOnly} />}
      <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-zinc-800/80 pt-3 text-xs text-zinc-500">{(["file", "ai", "logged", "missing"] as const).map((h) => <span key={h} className="flex items-center gap-1"><HowMark how={h} />{({ file: "from file", ai: "found by AI", logged: "from the log", missing: "not recorded" })[h]}</span>)}</p>
    </div>
  );
}

function Part({ st, c, readOnly }: { st: Studio; c: Component; readOnly?: boolean }) {
  const ch = use(st, canChange), m = use(st, (s) => s.m)!, mine = useMemo(() => c.stepIds.map((id) => m.steps.find((s) => s.id === id)).filter((s): s is AiStep => !!s).sort((a, b) => a.start.localeCompare(b.start)), [c, m]);
  // the most specific prompt first: part, then file, then the whole video
  const best = useMemo(() => [...mine].sort((a, b) => ["part", "file", "video"].indexOf(a.scope) - ["part", "file", "video"].indexOf(b.scope))[0], [mine]);
  const [pick, setPick] = useState(best?.id), step = mine.find((s) => s.id === pick) ?? best, [full, setFull] = useState<AiStepFull | null>(null), [err, setErr] = useState(""), models = useModels();
  useEffect(() => { let on = true; setFull(null); setErr(""); if (step) getStep(step.id).then((s) => on && setFull(s)).catch((e) => on && setErr((e as ApiError).message)); return () => { on = false; }; }, [step?.id]);
  const line = c.line ? m.script.find((l) => l.n === c.line) : undefined, settings = Object.entries(c.props).filter(([, v]) => !Array.isArray(v?.v) || typeof v.v[0] !== "object"), edits = full?.edits.filter((e) => e.componentIds.includes(c.id)) ?? [], ref = refVoice(c, mine), media = c.files.filter((f) => f.role === "media" && /\.(wav|mp3)$/.test(f.path));
  return (
    <>
      <Section id="prompt" title="How the AI made it" open>
        {!step ? <>{<Empty>No AI step is recorded for this part.</Empty>}{ref && <RefVoice path={ref} />}</> : <>
          <Strip mine={mine} on={step.id} pick={setPick} />
          <PlainCard st={st} step={step} full={full} parts={m.components.filter((x) => x.stepIds.includes(step.id))} fps={m.fps} />
          <StepFacts step={step} models={models} />
          {ref && <RefVoice path={ref} />}
          <p className="mt-1 text-xs text-zinc-400">The prompt is <span data-scope className={cn("rounded-md px-1.5 py-0.5", step.scope === "part" ? "bg-emerald-400/15 text-emerald-300" : "bg-amber-400/15 text-amber-200")}>{SCOPE[step.scope]}</span></p>
          {err && <><p className="mt-1 text-xs text-rose-300">The full text cannot be loaded: {err} This is the start of it.</p><Long text={step.prompt.preview} name="prompt" open /></>}
        </>}
      </Section>
      {!readOnly && ch && c.controls.length > 0 && <Section id="controls" title="Change it now, no AI" open><Controls st={st} c={c} ids={c.controls} /></Section>}
      {step && <Section id="io" title="Input and output" open={false}>
        {!!step.filesGiven?.length && <><p className="mb-1 text-xs text-zinc-400">Given to it in the prompt{step.baseVersion ? `, from ${step.baseVersion}` : ""}</p><ul className="num mb-3 max-h-28 space-y-0.5 overflow-auto text-xs text-zinc-300">{step.filesGiven.map((f) => <li key={f.path + f.why} className="truncate" title={f.path}>{f.why === "frame" ? "The picture of the note" : short(f.path)}</li>)}</ul></>}
        <p className="mb-1 text-xs text-zinc-400">Files it read</p>{step.filesRead.length ? <ul className="num mb-3 max-h-28 space-y-0.5 overflow-auto text-xs text-zinc-300">{step.filesRead.map((f) => <li key={f} className="truncate" title={f}>{short(f)}</li>)}</ul> : <p className="mb-3 text-sm text-zinc-500 italic">not recorded</p>}
        <p className="mb-1 text-xs text-zinc-400">Its answer</p><Long text={full?.outputText || step.output.preview || "not recorded"} name="answer" />
      </Section>}
      {edits.length > 0 && <Section id="edits" title={`Code changes to this part (${edits.length})`} open={false}><div className="space-y-3">{edits.slice(0, 20).map((e, i) => <div key={i}><p className="num mb-1 truncate text-xs text-zinc-400">{short(e.file)}</p>{e.before && <pre className="num max-h-40 overflow-auto rounded-t-md bg-rose-500/10 p-2 text-xs whitespace-pre-wrap text-rose-200">{e.before}</pre>}<pre className={cn("num max-h-40 overflow-auto bg-emerald-500/10 p-2 text-xs whitespace-pre-wrap text-emerald-200", e.before ? "rounded-b-md" : "rounded-md")}>{e.after}</pre></div>)}</div></Section>}
      {line && c.kind === "voice" && (!c.controls.includes("take") || !ch || readOnly) && line.takes.length > 0 && <Section title={`Takes (${line.takes.length})`}><ul className="space-y-1">{line.takes.map((t, i) => <li key={t.id} className="flex items-center gap-2 text-sm"><Sound src={fileUrl(m.id, t.file)} label={`take ${i + 1}`} />Take {i + 1}{t.chosen && " · in the video"}</li>)}</ul></Section>}
      {c.kind !== "voice" && media.length > 0 && <Section title="Listen"><ul className="space-y-1">{media.map((f) => <li key={f.path} className="flex items-center gap-2 text-sm"><Sound src={fileUrl(m.id, f.path)} label={short(f.path)} /><span className="num truncate text-xs">{short(f.path)}</span></li>)}</ul></Section>}
      <Section id="settings" title="Settings" open={c.controls.length === 0}>{settings.length ? <dl className="grid grid-cols-[132px_1fr_16px] gap-x-3 gap-y-1 text-sm">{settings.map(([k, v]) => <div key={k} className="contents"><dt className="text-zinc-400">{words(k)}</dt><dd className="min-w-0"><Value val={v} /></dd><dd><HowMark how={v.how} src={v.src} /></dd></div>)}</dl> : <p className="text-sm text-zinc-500">No settings are recorded.</p>}</Section>
      {c.files.length > 0 && <Section id="files" title={`Files (${c.files.length})`} open={false}><ul className="space-y-1">{c.files.map((f, i) => <FileRow key={i} vid={m.id} f={f} />)}</ul></Section>}
      {!readOnly && <Section id="decide" title="What needs to change?" open={false}><Decide st={st} c={c} step={step} full={full} /></Section>}
    </>
  );
}
/** Model, worked time and tokens of a step. Each one comes from the run's log, and says so. */
function StepFacts({ step, models }: { step: AiStep; models: { id: string; label: string }[] }) {
  return <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-sm"><span data-model title={step.model}>{models.find((x) => x.id.toLowerCase().replace(/[^a-z0-9]/g, "") === step.model.toLowerCase().replace(/[^a-z0-9]/g, ""))?.label ?? modelName(step.model)}</span><HowMark how={step.model && step.model !== "hidden" ? "logged" : "missing"} />
    <span className="text-xs text-zinc-400">{step.requestedModel && step.requestedModel !== step.model && step.model !== "hidden" ? `(asked for ${modelName(step.requestedModel)}) ` : ""}·</span>
    {worked(step) > 0 ? <><span data-worked className="text-xs text-zinc-400" title={worked(step) < step.ms ? `${dur(step.ms)} from start to end, with waiting` : undefined}>{dur(worked(step))}</span><HowMark how="logged" /></> : <><span className="text-xs text-zinc-400">time not recorded</span><HowMark how="missing" /></>}
    <span className="text-xs text-zinc-400">·</span>{step.tokens ? <><span data-tokens className="text-xs text-zinc-400">{big(step.tokens.in + step.tokens.cacheRead + step.tokens.cacheWrite)} tokens in, {big(step.tokens.out)} out</span><HowMark how="logged" /></> : <><span className="text-xs text-zinc-400">tokens not recorded</span><HowMark how="missing" /></>}
    <span className="text-xs text-zinc-400">· price not recorded</span></p>;
}
/** Every AI step of the video, also those that made no part (fact checks, reviews, the build brief, takes that were not used). One click opens its plain card. */
function AllSteps({ st, on, set, model, flags }: { st: Studio; on: string | null; set: (id: string | null) => void; model: string | null; flags: Map<string, "red" | "amber"> }) {
  const m = use(st, (s) => s.m)!, models = useModels(), list = useMemo(() => [...m.steps].filter((s) => !model || s.model === model).sort((a, b) => a.start.localeCompare(b.start)), [m, model]);
  return <Section id="allsteps" title={`All AI steps (${list.length}${model ? ` of ${m.steps.length}` : ""})`} open>
    <ul className="space-y-0.5">{list.map((s) => { const parts = m.components.filter((c) => c.stepIds.includes(s.id)), k = stepKind(s, parts), f = flags.get(s.id); return <li key={s.id} data-allstep={s.id}>
      <button aria-expanded={on === s.id} onClick={() => set(on === s.id ? null : s.id)} className={cn("flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm hover:bg-zinc-800/60", on === s.id && "bg-zinc-800/60")}><KindIcon kind={k} /><span className="w-14 shrink-0 text-xs text-zinc-400">{ROLE[s.role]}</span><span className="min-w-0 flex-1 truncate">{s.title}</span>{f && <Dot level={f} />}{!parts.length && <span className="shrink-0 text-2xs text-zinc-500">no part</span>}<span className="shrink-0 text-xs text-zinc-500">{modelLabel(s.model)}</span><WhereChip model={s.model} /></button>
      {on === s.id && <OneStep st={st} step={s} parts={parts} models={models} />}
    </li>; })}</ul>
  </Section>;
}
function OneStep({ st, step, parts, models }: { st: Studio; step: AiStep; parts: Component[]; models: { id: string; label: string }[] }) {
  const m = use(st, (s) => s.m)!, [full, setFull] = useState<AiStepFull | null>(null), [err, setErr] = useState(""), box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.parentElement?.scrollIntoView({ block: "start" }); }, []); // the list is long: the opened step comes into sight
  useEffect(() => { let on = true; getStep(step.id).then((s) => on && setFull(s)).catch((e) => on && setErr((e as ApiError).message)); return () => { on = false; }; }, [step.id]);
  return <div ref={box} className="mb-2 space-y-2 pl-1.5"><PlainCard st={st} step={step} full={full} parts={parts} fps={m.fps} /><StepFacts step={step} models={models} />{typeof step.params?.reference === "string" && <p className="text-sm">Reference voice: <b className="font-medium">{(step.params.reference as string).split("/").pop()}</b></p>}
    {err && <><p className="text-xs text-rose-300">The full text cannot be loaded: {err}</p><Long text={step.prompt.preview} name="prompt" open /></>}</div>;
}
/** Time that the AI worked. Old runs also have long waits between messages, which do not count. */
const worked = (s: AiStep) => (typeof s.params.activeMs === "number" ? s.params.activeMs : s.ms);
const short = (p: string) => p.replace(/^.*\/videos\/[^/]+\/(?:tree|work)\/[^/]+\//, "").replace(/^\/home\/[^/]+\//, "~/");
/** The recorded steps of this part, in order. Click one to see it. */
/** The voice a line was spoken from. After a Studio take it is in the line's values (`refVoice`, from the take record); before, in the voice step. */
export const refVoice = (c: Component, steps: AiStep[]): string | undefined => { const v = c.props.refVoice?.v; if (typeof v === "string" && v) return v; return steps.flatMap((s) => [s.params?.reference, s.params?.ref]).find((x): x is string => typeof x === "string" && !!x); };
const RefVoice = ({ path }: { path: string }) => <p data-refvoice className="mt-1 text-sm">Reference voice: <b className="font-medium">{path.split("/").pop()}</b> <span className="num text-xs break-all text-zinc-400">{short(path)}</span></p>;
function Strip({ mine, on, pick }: { mine: AiStep[]; on: string; pick: (id: string) => void }) {
  return <ol aria-label="Steps" className="flex flex-wrap items-center gap-y-1">{mine.map((s, i) => <li key={s.id} className="flex items-center">{i > 0 && <span aria-hidden className="mx-1 h-px w-3 bg-zinc-600" />}<Tip text={`${s.title} · ${modelName(s.model)}`}><button data-step={s.id} aria-pressed={s.id === on} onClick={() => pick(s.id)} className={cn("max-w-44 truncate rounded-md border px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800", s.id === on && "border-sky-400/70 bg-sky-400/10 text-zinc-50", s.status !== "ok" && "text-rose-300")}>{ROLE[s.role]}{mine.filter((x) => x.role === s.role).length > 1 ? ` ${mine.filter((x) => x.role === s.role).indexOf(s) + 1}` : ""}</button></Tip></li>)}</ol>;
}
function Long({ text, more, name, open }: { text: string; more?: boolean; name: string; open?: boolean }) {
  const [all, set] = useState(!!open), long = text.length > 420 || text.split("\n").length > 7;
  return (
    <div className="relative"><pre data-long={name} className={cn("num overflow-auto rounded-md bg-zinc-950 p-2.5 text-xs leading-[1.55] whitespace-pre-wrap text-zinc-200", all ? "max-h-[60vh]" : "max-h-[104px] overflow-hidden")}>{text}</pre>
      {long && !all && <div className="pointer-events-none absolute inset-x-0 bottom-7 h-10 bg-gradient-to-t from-zinc-950 to-transparent" />}
      {(long || more) && <div className="flex h-7 items-center gap-1"><Button variant="ghost" size="xs" className="text-zinc-400" onClick={() => set(!all)}>{more ? "Loading all of it…" : all ? "Show less" : `Show all of the ${name} (${big(text.length)} characters)`}</Button><Button variant="ghost" size="xs" className="text-zinc-400" onClick={() => void navigator.clipboard.writeText(text).then(() => toast("Copied"))}><Copy />Copy</Button></div>}
    </div>
  );
}
function FileRow({ vid, f }: { vid: string; f: Component["files"][number] }) {
  const [open, set] = useState(false), code = !/\.(wav|mp3|mp4|jpe?g|png)$/i.test(f.path);
  return <li><div className="flex items-center gap-2 text-xs">{/\.(wav|mp3)$/.test(f.path) && <Sound src={fileUrl(vid, f.path)} label={short(f.path)} />}<button disabled={!code} onClick={() => set(!open)} aria-expanded={code ? open : undefined} className="num min-w-0 truncate rounded-sm py-1 text-left text-zinc-200 enabled:hover:text-sky-300" title={f.path}>{short(f.path)}{f.line ? <span className="text-zinc-500">:{f.line}</span> : null}</button><span className="text-zinc-500">{({ code: "code", media: "media", data: "data" })[f.role]}</span></div>{open && <Code vid={vid} f={f} />}{/\.(jpe?g|png)$/i.test(f.path) && <img alt="" src={fileUrl(vid, f.path)} className="mt-1 max-h-40 rounded-md" />}</li>;
}
function Code({ vid, f }: { vid: string; f: Component["files"][number] }) {
  const [t, set] = useState<string[] | null>(null), [err, setErr] = useState(""), [all, setAll] = useState(false), a = f.line ?? 1, b = f.endLine ?? a, at = useRef<HTMLDivElement>(null);
  useEffect(() => { api<{ text: string }>(vurl(vid, `/file?path=${encodeURIComponent(f.path)}&line=${a}`)).then((r) => set(r.text.split("\n"))).catch((e) => setErr((e as Error).message)); }, [vid, f.path, a]);
  // when the source has loaded, and when the whole file opens: bring the line of this part onto the screen
  useEffect(() => { if (t) at.current?.scrollIntoView({ block: "center", behavior: all ? "auto" : "smooth" }); }, [all, !!t]); // eslint-disable-line
  if (err) return <p className="text-xs text-rose-300">{err}</p>; if (!t) return <Skel />;
  const from = all ? 1 : Math.max(1, a - 3), to = all ? t.length : Math.min(t.length, Math.min(b, a + 40) + 3);
  return <div className="mt-1"><div data-code className="num max-h-96 overflow-auto rounded-md bg-zinc-950 py-2 text-xs leading-[1.55]">{t.slice(from - 1, to).map((x, i) => { const n = from + i, hit = n >= a && n <= b; return <div key={n} ref={n === a ? at : undefined} data-hit={hit || undefined} className={cn("flex w-max min-w-full pr-3", hit && "bg-sky-400/10")}><span className="w-11 shrink-0 pr-3 text-right text-zinc-600 select-none">{n}</span><span className="whitespace-pre">{tint(x)}</span></div>; })}</div><div className="flex"><Button variant="ghost" size="xs" className="text-zinc-400" onClick={() => setAll(!all)}>{all ? "Only these lines" : "Show the whole file"}</Button><Button variant="ghost" size="xs" className="text-zinc-400" onClick={() => void navigator.clipboard.writeText(`${f.path}:${a}`).then(() => toast("Path copied"))}><Copy />Copy the path</Button></div></div>;
}
/** Very small syntax colour: comments, strings, numbers, keywords. */
function tint(s: string) {
  const out: React.ReactNode[] = []; let last = 0, k = 0;
  for (const x of s.matchAll(/(\/\/.*$|^\s*#.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(const|let|function|return|if|else|for|of|in|import|from|export|async|await|def|class|with|as|type)\b|\b(\d+(?:\.\d+)?)\b/g)) { if (x.index > last) out.push(s.slice(last, x.index)); out.push(<span key={k++} className={x[1] ? "text-zinc-500" : x[2] ? "text-emerald-300" : x[3] ? "text-sky-300" : "text-amber-200"}>{x[0]}</span>); last = x.index + x[0].length; }
  out.push(s.slice(last)); return out;
}

function Recipe({ st, readOnly }: { st: Studio; readOnly?: boolean }) {
  const m = use(st, (s) => s.m)!;
  return (
    <>
      <ul className="divide-y divide-zinc-800/70">{m.recipe.map((r) => <RecipeLine key={r.key + r.label} st={st} r={r} readOnly={readOnly} />)}</ul>
      {m.recipe.length === 0 && <Empty>No recipe is recorded for this video.</Empty>}
      {m.steps.length > 0 && <AiSteps st={st} />}
      {m.facts.length > 0 && <Section title={`Facts and sources (${m.facts.length})`} open={false}><ul className="space-y-2.5 text-sm">{m.facts.map((f) => <li key={f.id}>{f.claim}<span className="mt-0.5 block text-xs text-zinc-400">{f.url ? <a href={f.url} target="_blank" rel="noreferrer" className="text-sky-300 hover:underline">{f.source}</a> : f.source}{f.lines.length > 0 && <> · {f.lines.map((n) => { const l = m.script.find((x) => x.n === n); return <button key={n} className="mr-1.5 hover:text-zinc-200" onClick={() => l && st.player.seek(l.f0)}>line {n}{l ? ` at ${ts(l.f0, m.fps)}` : ""}</button>; })}</>}</span></li>)}</ul></Section>}
      {m.openIssues.length > 0 && <Section title={`Known problems (${m.openIssues.length})`} open={false}><ul className="list-disc space-y-1 pl-4 text-sm text-zinc-300">{m.openIssues.map((x, i) => <li key={i}>{x}</li>)}</ul></Section>}
      {m.warnings.length > 0 && <Section title={`Import warnings (${m.warnings.length})`} open={false}><ul className="space-y-1 text-xs text-zinc-400">{m.warnings.map((x, i) => <li key={i}>{x}</li>)}</ul></Section>}
    </>
  );
}
/** "AI use" and the list of all steps. A click on a step with problems opens it in the list; a click on a model shows only its steps. */
function AiSteps({ st }: { st: Studio }) {
  const m = use(st, (s) => s.m)!, [on, set] = useState<string | null>(null), [model, setModel] = useState<string | null>(null), [flags, setFlags] = useState(new Map<string, "red" | "amber">());
  useEffect(() => { let live = true; api<AiUse>(vurl(m.id, "/ai-use")).then((u) => live && setFlags(new Map(u.flagged.map((f) => [f.id, f.level])))).catch(() => {}); return () => { live = false; }; }, [m.id]);
  return <><AiUseSection st={st} vid={m.id} model={model} onModel={setModel} onStep={(id) => { setModel(null); set(id); setTimeout(() => document.querySelector(`[data-allstep="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "start" }), 50); }} /><AllSteps st={st} on={on} set={set} model={model} flags={flags} /></>;
}
function RecipeLine({ st, r, readOnly }: { st: Studio; r: RecipeRow; readOnly?: boolean }) {
  const [open, set] = useState(false), editable = use(st, canChange), ids = r.controls?.filter((x) => ["captionStyle", "music", "grade"].includes(x)) ?? [], can = !readOnly && editable && ids.length > 0; // the others need one part
  return (
    <li data-recipe={r.key} className="group py-2">
      <div className="grid grid-cols-[92px_1fr_16px_auto] items-start gap-x-3 text-sm"><span className="text-zinc-400">{r.label}</span><Value val={r.value} className="line-clamp-4" /><span className="pt-0.5"><HowMark how={r.value.how} src={r.value.src} /></span>
        <span className="flex">{can && <Button variant="outline" size="xs" aria-expanded={open} onClick={() => set(!open)}>{open ? "Close" : "Change"}</Button>}{!readOnly && <Tip text="Leave a note about this"><Button variant="ghost" size="icon-xs" aria-label={`Note about ${r.label}`} className="text-zinc-500 group-hover:text-zinc-300" onClick={() => st.openDraft({ targets: [], explicit: true, range: null, text: `${r.label}: ` })}><StickyNote /></Button></Tip>}</span></div>
      {open && can && <div className="mt-2 rounded-lg bg-zinc-950/40 px-3 py-2"><Controls st={st} ids={ids} /></div>}
    </li>
  );
}
