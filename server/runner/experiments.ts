// "More detail, or another model?": up to 2 models x 2 prompts on the same input. The server hides the names until the owner picks.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Experiment, Note, VideoManifest } from "../../shared/types.ts";
import { mustAnswer, visibility } from "./notes.ts";
import { assertAllowed, model, seesImages } from "./models.ts";
import { lastJson } from "./overrides.ts";
import { commonValues, exampleText, FULLER, FULLER_LABEL, promptDiff, render, rewritePrompt, sec } from "./prompt.ts";
import { run } from "./proc.ts";
import { runStep, runTakes } from "./recorder.ts";
import { again, ctxAt, imagesOf, recipeOf } from "./rerun.ts";
import { data, getStep, put, recorderSteps, safeId } from "./store.ts";
import type { RunnerCtx, StepMeta } from "./types.ts";

type Arm = Experiment["arms"][number]; type Kind = "same" | "fuller";
export type Part = (typeof FULLER)[number];
const SAMPLES = { text: 2, audio: 2, stills: 1 };

async function examples(ctx: RunnerCtx): Promise<string | null> {
  try { const notes = (await import("../db.ts")).listNotes(ctx.videoId); return exampleText(recorderSteps((s) => s.params.videoId === ctx.videoId), notes); } catch { return null; }
}
const frameAt = (ctx: RunnerCtx, f: number) => ctx.frame({ id: "", videoId: ctx.videoId, version: ctx.base, f0: f, f1: f + 1, frame: f, targets: [], text: "", tags: [], verdict: "fix", status: "draft", replies: [], createdAt: "", updatedAt: "" } as Note).catch(() => null);

/** Add the missing parts of the fixed list to a stored prompt, before its answer rules. Nothing else is touched. */
export function makeFuller(prompt: string, had: string[], m: VideoManifest, at: Pick<Note, "targets" | "f0" | "f1" | "frame">, ctx: Pick<RunnerCtx, "rules">, hasFrame: boolean, ex: string | null) {
  const { values } = commonValues(m, at, ctx.rules), missing = FULLER.filter((p) => !had.includes(p));
  const r = render("note", { ...values, frameTime: hasFrame ? sec(at.frame, m.fps) : null, box: "", examples: ex }, missing.filter((p) => p !== "frame")), added = r.parts as Part[];
  let extra = r.text.trim(); if (hasFrame && missing.includes("frame")) { extra = `## The picture\nThe attached picture is the exact frame at ${sec(at.frame, m.fps)}.\n\n${extra}`; added.unshift("frame"); }
  const cut = prompt.lastIndexOf("## Your answer");
  return { text: !added.length ? prompt : cut > 0 ? `${prompt.slice(0, cut)}${extra}\n\n${prompt.slice(cut)}` : `${prompt.trimEnd()}\n\n${extra}\n`, added, unavailable: missing.filter((p) => !added.includes(p)) };
}

export interface ExperimentInfo { samples: number; added: string[]; unavailable: string[]; diff: ReturnType<typeof promptDiff> }
const infoPath = (id: string) => join(data(), "experiments", `${safeId(id)}.json`);
/** The exact difference between the two prompts, in words and line by line. */
export async function experimentInfo(id: string): Promise<ExperimentInfo | null> { const { readJson } = await import("./store.ts"); return readJson<ExperimentInfo>(infoPath(id)); }

export async function startExperiment(exp: Experiment, opts: { models: string[]; prompts: Kind[] }, ctx: RunnerCtx): Promise<{ arms: Arm[] }> {
  const models = [...new Set(opts.models)], kinds = [...new Set(opts.prompts)]; if (!kinds.length) kinds.push("same");
  if (!models.length || models.length > 2 || kinds.length > 2) throw new Error("A test compares at most 2 models and 2 prompts.");
  const tts = models.filter((m) => model(m).can.includes("tts")); for (const m of models) { assertAllowed(m, ctx.videoId, visibility(ctx)); await mustAnswer(ctx, m); }
  if (tts.length && tts.length < models.length) throw new Error("Voices and text models cannot be in the same test.");
  const part = ctx.manifest.components.find((c) => c.id === exp.target), src = part ? undefined : getStep(exp.target.replace(/^step:/, ""));
  if (!part && !src) throw new Error("This part or step does not exist.");
  const arms: Arm[] = [], letter = () => `arm${arms.length + 1}`, add = (a: Omit<Arm, "id">) => arms.push({ id: letter(), ...a });
  const save = (i: Omit<ExperimentInfo, "samples">, samples: number) => put(infoPath(exp.id), JSON.stringify({ samples, ...i }));

  if (tts.length) {
    const line = part?.line ?? (src?.params.voice as { line: number } | undefined)?.line; if (!line) throw new Error("Pick a voice line to compare voices.");
    if (kinds.includes("fuller")) ctx.log("A voice gets only the words, so there is no fuller prompt. Only the voices are compared.");
    save({ added: [], unavailable: [], diff: [] }, SAMPLES.audio);
    for (const m of models) {
      ctx.on("Voice"); let sid = "", old = new Set(ctx.manifest.script.find((l) => l.n === line)?.takes.map((t) => t.id));
      try { const t = await runTakes({ videoId: ctx.videoId, base: ctx.base, line, n: SAMPLES.audio, engine: m, experimentId: exp.id }, { ...ctx, onStep: (s) => { sid = s.id; ctx.onStep(s); } }); for (const x of t.filter((x) => !old.has(x.id)).slice(0, SAMPLES.audio)) add({ stepId: sid, model: m, promptKind: "same", outputKind: "audio", output: x.file, ok: x.ok }); }
      catch (e) { if (ctx.signal.aborted) throw e; add({ stepId: sid, model: m, promptKind: "same", outputKind: "audio", output: "", ok: false }); ctx.log(`One voice failed: ${(e as Error).message}`); }
    }
    return { arms };
  }

  const ex = kinds.includes("fuller") ? await examples(ctx) : null;
  if (src && recipeOf(src)) { // a note that changed the video: compare stills
    const c = await ctxAt(ctx, (src.params.base as StepMeta["base"])?.version), n = recipeOf(src)!.note, img = imagesOf(src).length > 0;
    const f = makeFuller(src.promptText, (src.params.promptParts as string[]) ?? [], c.manifest, n, ctx, img, ex); if (kinds.includes("fuller") && !f.added.length) throw new Error(nothingToAdd(f.unavailable));
    save({ added: f.added.map((p) => FULLER_LABEL[p]), unavailable: f.unavailable.map((p) => FULLER_LABEL[p]), diff: promptDiff(src.promptText, f.text) }, SAMPLES.stills);
    const at = [...new Set([n.f0, Math.floor((n.f0 + n.f1) / 2), n.f1 - 1])];
    for (const m of models) for (const k of kinds) {
      ctx.on("Stills"); const job = `${exp.id}-${arms.length + 1}`;
      const { res, dir } = await again(src, m, c, { jobId: job, prompt: k === "fuller" ? f.text : undefined, examples: k === "fuller" ? ex : undefined, meta: { experimentId: exp.id, jobId: ctx.jobId } });
      let output = "", ok = false; if (res.ok) try { output = await strip(await c.engine.stills(dir, at), join(data(), "experiments", `${exp.id}-${arms.length + 1}.jpg`), ctx.signal); ok = true; } catch (e) { if (ctx.signal.aborted) throw e; ctx.log(`Stills failed: ${(e as Error).message}`); }
      add({ stepId: res.step.id, model: m, promptKind: k, outputKind: "stills", output, ok });
    }
    return { arms };
  }

  // Text: rewrite a spoken line, or run a stored text step again
  const c = src ? await ctxAt(ctx, (src.params.base as StepMeta["base"])?.version) : ctx, line = part?.line;
  if (!src && !line) throw new Error("Text tests work on a voice line or a caption. For a picture, open a run that changed it and test that run.");
  const l = c.manifest.script.find((x) => x.n === line), at = l ? { targets: part ? [part.id] : [], f0: l.f0, f1: l.f1, frame: l.f0 } : { targets: (src?.params.componentIds as string[]) ?? [], f0: 0, f1: 1, frame: 0 };
  const img = src ? imagesOf(src)[0] ?? null : kinds.includes("fuller") ? await frameAt(c, at.frame) : null;
  const same = src ? src.promptText : rewritePrompt({ m: c.manifest, n: line!, rules: ctx.rules, parts: ["task", "line", "fit", "answer"] }).text, had = src ? (src.params.promptParts as string[]) ?? [] : [];
  const f = makeFuller(same, had, c.manifest, at, ctx, !!img && models.every(seesImages), ex); if (kinds.includes("fuller") && !f.added.length) throw new Error(nothingToAdd(f.unavailable));
  save({ added: f.added.map((p) => FULLER_LABEL[p]), unavailable: f.unavailable.map((p) => FULLER_LABEL[p]), diff: promptDiff(same, f.text) }, SAMPLES.text);
  const todo = models.flatMap((m) => kinds.flatMap((k) => Array.from({ length: SAMPLES.text }, (_, i) => ({ m, k, i })))), out: Omit<Arm, "id">[] = new Array(todo.length);
  let next = 0; ctx.on("Text");
  await Promise.all([0, 1, 2].map(async () => { for (let t = next++; t < todo.length; t = next++) {
    const { m, k, i } = todo[t], pics = k === "fuller" ? (f.added.includes("frame") || had.includes("frame")) && img ? [img] : [] : src ? imagesOf(src) : [];
    const { step, reply } = await runStep({ model: m, system: src?.systemText, prompt: k === "fuller" ? f.text : same, images: pics, params: { timeoutMs: 5 * 60_000, ...(model(m).where === "cloud" ? {} : { seed: 11 + i, temperature: 0.8 }) }, signal: ctx.signal },
      { videoId: ctx.videoId, visibility: visibility(ctx), role: src?.role ?? "script", title: src?.title ?? `Rewrite line ${line}`, jobId: ctx.jobId, experimentId: exp.id, parentId: src?.id, componentIds: at.targets, base: { version: c.base }, extra: { promptParts: k === "fuller" ? [...had, ...f.added] : had, sample: i + 1 }, source: ctx });
    const j = lastJson(reply.text), text = typeof j?.line === "string" ? j.line.trim() : reply.text.trim();
    out[t] = { stepId: step.id, model: m, promptKind: k, outputKind: "text", output: reply.status === "ok" ? text : "", ok: reply.status === "ok" && (!!src || !!j?.line) };
  } }));
  if (ctx.signal.aborted) throw Object.assign(new Error("Stopped."), { name: "AbortError" });
  for (const a of out) add(a); return { arms };
}
const nothingToAdd = (u: Part[]) => `This prompt already has everything on the list${u.length ? `, or the Studio does not have it (${u.map((p) => FULLER_LABEL[p]).join(", ")})` : ""}. Compare models instead.`;

/** Up to 3 stills next to each other in one picture, so one arm is one file. */
async function strip(files: string[], out: string, signal: AbortSignal) {
  const fs = files.filter(existsSync); if (!fs.length) throw new Error("no stills"); put(join(dirname(out), ".keep"), "");
  const r = await run(["ffmpeg", "-v", "error", "-y", ...fs.flatMap((f) => ["-i", f]), "-filter_complex", fs.length > 1 ? `${fs.map((_, i) => `[${i}]scale=540:-2[s${i}]`).join(";")};${fs.map((_, i) => `[s${i}]`).join("")}hstack=inputs=${fs.length}` : "scale=540:-2", "-frames:v", "1", "-q:v", "3", out], { cwd: dirname(out), timeoutMs: 60_000, signal });
  if (r.code) throw new Error(r.err.slice(0, 300)); return out;
}

/** What one pick means, in plain words. One test is weak evidence, and the text says so. */
export function explainPick(e: Experiment, base?: { model: string }): string {
  if (e.state !== "picked") return "";
  if (!e.pick || e.pick === "none") return "None was good. More detail and another model did not help, so the limit is probably the data or the tool, not the prompt.";
  const a = e.arms.find((x) => x.id === e.pick); if (!a) return "";
  const models = new Set(e.arms.map((x) => x.model)), kinds = new Set(e.arms.map((x) => x.promptKind)), first = base?.model ?? e.arms.find((x) => x.promptKind === "same")?.model, other = models.size > 1 && a.model !== first, fuller = a.promptKind === "fuller", name = (() => { try { return model(a.model).label; } catch { return a.model; } })();
  const what = fuller && other ? "Both helped: more detail and the other model." : fuller ? "The prompt was too thin. More detail with the same model was enough." : other ? "The model was the limit. The other model did better with the same prompt." : kinds.size > 1 || models.size > 1 ? "The first setup was already the best. If you do not like it, ask for more tries." : "You picked one of several tries with the same setup.";
  return `You picked ${name}${kinds.size > 1 ? ` with the ${fuller ? "fuller" : "same"} prompt` : ""}. ${what} This is one test, so look at the score before you change a habit.`;
}
