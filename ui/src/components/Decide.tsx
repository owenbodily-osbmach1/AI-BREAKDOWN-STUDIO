import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { AiStep, AiStepFull, Component, Experiment, Job, Score } from "@shared/types";
import { modelName, voiceId } from "@shared/models";
import { modelLabel } from "@shared/aiview";
import { api, fileUrl, mediaUrl, useBuilt, vurl } from "@/lib/api";
import { isActive, use, type Studio } from "@/lib/store";
import { dur } from "@/lib/util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Sound } from "./Controls";
import { Skel } from "./bits";

export interface Model { id: string; label: string; where: "cloud" | "local"; can: ("code" | "text" | "tts")[]; available?: boolean; why?: string }
const WHERE = { cloud: "cloud", local: "your own computer" };
let cache: Promise<Model[]> | null = null;
/** The configured models, or null while they load. When none answers, the next use asks again: the person may have just connected one. */
export function useModelList() { const [m, set] = useState<Model[] | null>(null); useEffect(() => { cache ??= api<Model[]>("/api/models"); cache.then((l) => { set(l); if (!l.some((x) => x.available !== false && x.can.includes("code"))) cache = null; }).catch(() => { cache = null; }); }, []); return m; }
const NONE: Model[] = [];
export const useModels = () => useModelList() ?? NONE;
const need = (s: AiStep): "code" | "text" | "tts" => (s.role === "voice" ? "tts" : ["code", "edit", "3d", "fix"].includes(s.role) ? "code" : "text");
/** Transcripts write "claude-opus-5-6", the model list can write "claude-opus-5.5". */
const key = (id: string) => id.toLowerCase().replace(/[^a-z0-9]/g, "");
/** The id in the model list for a model name from an old step. Voice steps use the full product name. */
const known = (id: string, list: Model[]) => list.find((m) => key(m.id) === key(id))?.id ?? voiceId(id);
/** What a model test can work on: a run that the Studio recorded, or the words of one line. Runs from before the Studio made the whole video at once. */
const testTarget = (c: Component, s?: AiStep) => (s?.source === "recorder" && s.role !== "voice" ? `step:${s.id}` : c.line ? c.id : null);
type Why = "thin" | "ignored" | "setting" | "unsure";
const CHOICES: [Why, string, string][] = [["thin", "The prompt was too thin", "Your wish is not in the prompt. Add it and run the same model again."], ["ignored", "The model ignored the prompt", "Your wish is in the prompt. Try another model on the same prompt."], ["setting", "A setting or the code is wrong", "Leave a note. The AI fixes the code."], ["unsure", "Not sure", "Run this prompt and a fuller one on both models. Pick the best without seeing the names."]];

export function Decide({ st, c, step, full }: { st: Studio; c: Component; step?: AiStep; full: AiStepFull | null }) {
  const [why, setWhy] = useState<Why | null>(null), [prompt, setPrompt] = useState(""), [model, setModel] = useState(""), [busy, setBusy] = useState(false), [job, setJob] = useState<string | null>(null), [exp, setExp] = useState<Experiment | null>(null);
  const models = useModels(), rerunOk = useBuilt("rerun"), expOk = useBuilt("experiments"), secret = use(st, (s) => s.m?.visibility !== "public"), target = testTarget(c, step), usable = step ? models.filter((m) => m.can.includes(need(step)) && m.id !== known(step.model, models) && m.available !== false && !(secret && m.where === "cloud")) : [], j = use(st, (s) => s.jobs.find((x) => x.id === job));
  // both kinds of test run the first model again, so it must be set up and answer
  const first = step && models.find((m) => m.id === known(step.model, models)), gone = !step || !models.length ? "" : !first ? `${modelLabel(step.model)} made this, but it is not in studio.config.json, so it cannot run again. Add it there and restart the Studio, or leave a note instead.` : first.available === false ? `${first.label} made this, but it cannot run now: ${first.why ?? "it is not available."}` : secret && first.where === "cloud" ? `This video is private, so ${first.label} cannot be used: it runs in the cloud.` : "";
  useEffect(() => { setWhy(null); setJob(null); setExp(null); setPrompt(""); setModel(""); }, [c.id, step?.id]);
  useEffect(() => { if (full) setPrompt((p) => p || full.promptText); }, [full, why]);
  const choose = (w: Why) => { if (w === "setting") { st.openDraft({ targets: [c.id], explicit: true, tags: ["code"] }); return; } setWhy(w); };
  const going = useRef(false); // a double click comes before the next render
  const run = async (fn: () => Promise<void>) => { if (going.current) return; going.current = true; setBusy(true); try { await fn(); } catch (e) { toast.error((e as Error).message); } finally { going.current = false; setBusy(false); } };
  const rerun = () => run(async () => { const x = await api<Job>(`/api/steps/${step!.id}/rerun`, "POST", { prompt }); st.putJob(x); setJob(x.id); });
  const test = (prompts: ("same" | "fuller")[]) => run(async () => setExp(await api<Experiment>(vurl(st.s.id, "/experiments"), "POST", { target, models: [known(step!.model, models), model], prompts })));
  const same = !full || prompt.trim() === full.promptText.trim();
  if (exp) return <Blind st={st} exp={exp} role={step?.role} set={setExp} />;
  if (j && !isActive(j)) return <Rerun st={st} j={j} old={full} c={c} back={() => setJob(null)} />;
  return (
    <div data-decide>
      <div role="radiogroup" aria-label="What needs to change?" className="space-y-1">{CHOICES.map(([k, t, d]) => { const no = k === "setting" ? "" : !step ? "No prompt is recorded for this part." : !(k === "thin" ? rerunOk : expOk) ? "Not built yet." : k !== "thin" && !target ? "One big run made this part together with the whole video, so it cannot be tested alone. Leave a note instead." : "", off = !!no; return <button key={k} role="radio" aria-checked={why === k} disabled={off} onClick={() => choose(k)} className={cn("flex w-full items-start gap-2.5 rounded-md border border-transparent px-2 py-1.5 text-left hover:bg-zinc-800/60 disabled:opacity-50", why === k && "border-sky-400/50 bg-zinc-800/60")}><span className={cn("mt-1 size-3 shrink-0 rounded-full border border-zinc-500", why === k && "border-[4px] border-sky-400")} /><span><span className="block text-sm">{t}</span><span className="block text-xs text-zinc-400">{off ? no : d}</span></span></button>; })}</div>
      {why && why !== "setting" && step && <div className="mt-3 space-y-3">
        {why === "thin" && (full ? <Textarea aria-label="Prompt to run" value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={(e) => e.stopPropagation()} className="num max-h-80 min-h-40 text-xs md:text-xs" /> : <Skel />)}
        {gone && <p data-gone className="text-sm text-amber-200">{gone}</p>}
        {why !== "thin" && !gone && models.length > 0 && !usable.length && <p className="text-sm text-zinc-300">{need(step) === "tts" ? "Only one voice is connected, so there is no other one to compare. Use “3 more takes” instead." : secret && models.some((m) => m.where === "cloud") ? "No other local model answers now. This video is private, so a cloud model cannot be used. You can add local models to studio.config.json." : "No other model answers now. Start its server, or add a second model to studio.config.json and restart the Studio."}</p>}
        {why !== "thin" && !gone && usable.length > 0 && <Select value={model} onValueChange={setModel}><SelectTrigger aria-label="The other model" className="w-64"><SelectValue placeholder="Choose the other model" /></SelectTrigger><SelectContent position="popper">{usable.map((m) => <SelectItem key={m.id} value={m.id}>{m.label} <span className="text-zinc-500">({WHERE[m.where]})</span></SelectItem>)}</SelectContent></Select>}
        <div className="flex items-center gap-3">
          {why === "thin" ? <Button size="sm" variant="secondary" disabled={busy || same || !!j || !!gone} onClick={rerun}>{j ? "Running…" : "Run it again"}</Button> : <Button size="sm" variant="secondary" disabled={busy || !model || !!gone} onClick={() => test(why === "unsure" ? ["same", "fuller"] : ["same"])}>{why === "unsure" ? "Run all 4" : "Run both"}</Button>}
          <span className="text-xs text-zinc-500">{why === "unsure" ? "The fuller prompt gets the values, the script around it, your rules and the picture." : why === "thin" && same ? "Add what was missing to the prompt first." : step.scope === "video" ? "This prompt made the whole video. The run can take long." : "The video does not change until you accept."}</span>
        </div>
      </div>}
    </div>
  );
}
function Rerun({ st, j, old, c, back }: { st: Studio; j: Job; old: AiStepFull | null; c: Component; back: () => void }) {
  const [now, set] = useState<AiStepFull | null>(null), id = j.aiStepIds.at(-1);
  useEffect(() => { if (id) api<AiStepFull>(`/api/steps/${id}`).then(set).catch(() => {}); }, [id]);
  if (j.state === "failed" || j.state === "cancelled") return <div className="space-y-2 text-sm"><p className="text-rose-300">{j.error ?? "The run was stopped."}</p><Button variant="outline" size="sm" onClick={back}>Back</Button></div>;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">{([["Old answer", old], ["New answer", now]] as const).map(([t, s]) => <div key={t} className="min-w-0"><p className="mb-1 text-xs text-zinc-400">{t}{s ? ` · ${modelName(s.model)} · ${dur(s.ms)}` : ""}</p><pre className="num max-h-60 overflow-auto rounded-md bg-zinc-950 p-2 text-xs whitespace-pre-wrap">{s ? s.outputText || "(empty)" : "Loading…"}</pre></div>)}</div>
      <div className="flex gap-2">{j.result && <Button size="sm" variant="secondary" onClick={() => st.openCompare(j)}>Compare the videos</Button>}<Button size="sm" variant="secondary" onClick={() => { st.openDraft({ targets: [c.id], explicit: true, tags: ["code"], text: `Use the new answer from step ${id}.` }); back(); }}>Use the new one</Button><Button size="sm" variant="ghost" onClick={back}>Keep the old one</Button></div>
    </div>
  );
}
/** Blind test: the names stay hidden until the pick. */
function Blind({ st, exp, role, set }: { st: Studio; exp: Experiment; role?: string; set: (e: Experiment | null) => void }) {
  const [scores, setScores] = useState<Score[]>([]), done = exp.state === "picked", models = useModels(), nm = (id: string) => models.find((m) => m.id === known(id, models))?.label ?? modelName(id);
  useEffect(() => { if (exp.state !== "running") return; const t = setInterval(() => api<Experiment>(`/api/experiments/${exp.id}`).then((e) => { if (e.state !== "running") set(e); }).catch(() => {}), 1200); return () => clearInterval(t); }, [exp, set]);
  useEffect(() => { if (done) api<Score[]>("/api/scores").then(setScores).catch(() => {}); }, [done]);
  const pick = async (arm: string) => { try { set(await api<Experiment>(`/api/experiments/${exp.id}/pick`, "POST", { arm })); } catch (e) { toast.error((e as Error).message); } };
  if (exp.state === "running") return <p className="flex items-center gap-2 text-sm text-violet-300"><span className="breathe size-2 rounded-full bg-violet-400" />The test is running. You can keep watching.</p>;
  return (
    <div data-blind className="space-y-3">
      <p className="text-sm text-zinc-300">{done ? (exp.pick === "none" ? exp.explain || "None was good. More detail or another model does not fix this. The data or the tool is the limit." : `Your pick is marked. These are the names. ${exp.explain ?? ""}`) : "Which one is best? The names are hidden."}</p>
      <div className="grid gap-3 sm:grid-cols-2">{exp.arms.map((a, i) => <div key={a.id} data-arm={a.id} className={cn("rounded-lg border p-2", exp.pick === a.id && "border-emerald-400/70")}>
        <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-zinc-400"><span><b className="font-medium text-zinc-200">{"ABCDEF"[i]}</b>{done && ` · ${nm(a.model)} · ${a.promptKind === "fuller" ? "fuller prompt" : "same prompt"}`}</span>{a.ok === false && <span className="text-amber-300">⚠ check failed</span>}</div>
        {a.outputKind === "audio" ? <Sound src={fileUrl(st.s.id, a.output)} label={`answer ${"ABCDEF"[i]}`} /> : a.outputKind === "version" ? <video src={mediaUrl(st.s.id, a.output, "proxy.mp4")} controls playsInline className="max-h-80 rounded-md" /> : a.outputKind === "stills" ? <div className="flex gap-1">{a.output.split(/[,\n]/).filter(Boolean).map((p) => <img key={p} alt="" src={fileUrl(st.s.id, p.trim())} className="max-h-80 min-w-0 rounded-sm" />)}</div> : <pre className="num max-h-48 overflow-auto text-xs whitespace-pre-wrap">{a.output || "(empty)"}</pre>}
        {!done && <Button size="sm" variant="secondary" className="mt-2 w-full" onClick={() => void pick(a.id)}>Pick {"ABCDEF"[i]}</Button>}
      </div>)}</div>
      {done && !!exp.info?.added.length && <p data-added className="text-xs text-zinc-400">The fuller prompt added: {exp.info.added.join(", ")}.</p>}
      {!done ? <Button size="sm" variant="ghost" onClick={() => void pick("none")}>None is good</Button> : <>
        {scores.length > 0 && <ul className="text-xs text-zinc-400">{scores.filter((s) => !role || s.role === role).map((s, i) => <li key={i}>{nm(s.model)} picked {s.picked} of {s.tried} for {s.role}{s.promptKind === "fuller" ? " with a fuller prompt" : ""}</li>)}</ul>}
        <Button size="sm" variant="ghost" onClick={() => set(null)}>Close the test</Button></>}
    </div>
  );
}
