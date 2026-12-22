// Run a stored step again with one thing changed. The old result always stays.
import type { AiStepFull } from "../../shared/types.ts";
import { attempt, markChanges, notesBefore, modeOf, mustAnswer, restore, visibility, type Recipe } from "./notes.ts";
import { assertAllowed, model, seesImages } from "./models.ts";
import { guardLocks } from "./locks.ts";
import { credit, type Piece } from "./credit.ts";
import type { Built } from "./prompt.ts";
import { maskText, runStep, runTakes } from "./recorder.ts";
import { getStep, readJson } from "./store.ts";
import type { ModelRequest, RunnerCtx, RunResult, StepMeta } from "./types.ts";

export interface RerunChange { model?: string; prompt?: string; params?: Record<string, unknown> }
const PARAMS: Record<string, (v: unknown) => boolean> = { effort: (v) => ["none", "low", "medium", "high", "xhigh", "max"].includes(v as string), temperature: (v) => typeof v === "number" && v >= 0 && v <= 2, seed: (v) => Number.isInteger(v), maxTokens: (v) => Number.isInteger(v) && (v as number) > 0 && (v as number) <= 64_000 };
export function checkParams(p: Record<string, unknown> = {}): NonNullable<ModelRequest["params"]> {
  for (const [k, v] of Object.entries(p)) if (!Object.hasOwn(PARAMS, k) || !PARAMS[k](v)) throw new Error(`The setting ${k} cannot be changed to ${JSON.stringify(v)}.`); return p;
}
const sent = (s: AiStepFull) => Object.fromEntries(Object.entries(s.params).filter(([k, v]) => k in PARAMS && v !== undefined && v !== null)) as NonNullable<ModelRequest["params"]>;
/** The model a step asked for. Transcript steps keep the id that served them, which may no longer exist. */
export const modelOf = (s: AiStepFull) => String(s.params.requestedModel ?? s.model);

/** ctx for the version that the step started from, which may not be the current one. */
export async function ctxAt(ctx: RunnerCtx, version?: string): Promise<RunnerCtx> {
  if (!version || version === ctx.base) return ctx;
  try { return { ...ctx, base: version, manifest: await (await import("../manifest.ts")).getManifest(ctx.videoId, version) }; } catch (e) { throw new Error(`The version that this run started from (${version}) is not there any more: ${(e as Error).message}`); }
}
export const recipeOf = (s: AiStepFull) => typeof s.params.recipe === "string" ? readJson<Recipe>(s.params.recipe) : null;
export const imagesOf = (s: AiStepFull) => ((s.params.filesGiven ?? []) as { path: string; hash?: string; why: string }[]).filter((f) => f.why === "frame" && f.hash).map((f) => f.path);

/** Run a note step again in a fresh copy of the same code. Also used by experiments. */
export async function again(s: AiStepFull, id: string, ctx: RunnerCtx, o: { jobId: string; prompt?: string; params?: ModelRequest["params"]; meta: Partial<StepMeta>; examples?: string | null }) {
  const r = recipeOf(s)!, base = s.params.base as NonNullable<StepMeta["base"]>, { dir } = await ctx.engine.workspace(ctx.videoId, base.version, o.jobId), { start, from } = await restore(dir, base.prePatch || undefined);
  // A model with file tools and one without need different prompts. Then the same parts are written for the other kind, and the step says so.
  const switched = modeOf(id) !== r.mode, stored: Built = { text: o.prompt ?? s.promptText, parts: (s.params.promptParts as string[]) ?? [], files: ((s.params.filesGiven ?? []) as Built["files"]).filter((f) => f.why !== "frame"), images: imagesOf(s) };
  const FIXED = ["codeAgent", "codeJson", "retry"], all = ["frame", "values", "neighbours", "rules", "locks", "examples", "thread"];
  const res = await attempt({ ctx, dir, note: r.note, model: id, start, from, params: { ...sent(s), ...o.params }, examples: o.examples, ...(switched ? { without: all.filter((p) => !r.parts.includes(p) && !FIXED.includes(p)) } : { prompt: stored }),
    meta: { parentId: s.id, ...o.meta, extra: { ...o.meta.extra, adapted: switched ? `${model(id).label} works ${modeOf(id) === "json" ? "without file tools, so the code is inside the prompt" : "with file tools, so the code is not inside the prompt"}. The other parts are the same.` : undefined } } });
  return { res, dir, note: r.note, start, from };
}

export async function rerun(stepId: string, change: RerunChange, ctx: RunnerCtx): Promise<RunResult> {
  const s = getStep(stepId); if (!s) throw new Error("This step is not stored.");
  const keys = (["model", "prompt", "params"] as const).filter((k) => change[k] !== undefined);
  if (keys.length > 1) throw new Error("Change one thing at a time: the model, the prompt or the settings. If two things change, you cannot tell which one helped.");
  const id = change.model ?? modelOf(s), params = checkParams(change.params), vis = s.params.visibility === "private" ? "private" as const : visibility(ctx);
  if (s.role === "voice" && s.params.voice) {
    const v = s.params.voice as { line: number; text?: string }, c = await ctxAt(ctx, (s.params.base as StepMeta["base"])?.version); let sid = "";
    if (change.params) throw new Error("The settings of a voice cannot be changed here. Change the voice or the words.");
    await runTakes({ videoId: ctx.videoId, base: c.base, line: v.line, n: Number(s.params.takes ?? 2), text: change.prompt ?? v.text, engine: change.model ?? (s.params.requestedModel === "engine default" ? undefined : modelOf(s)), parentId: s.id }, { ...c, private: vis === "private", onStep: (x) => { sid = x.id; ctx.onStep(x); } });
    return { aiStepIds: [sid], message: "The new takes are in the list of this line." };
  }
  assertAllowed(id, ctx.videoId, vis); if (model(id).can.includes("tts")) throw new Error(`${model(id).label} is a voice. It cannot do this step.`); await mustAnswer(ctx, id);
  if (change.prompt !== undefined && !change.prompt.trim()) throw new Error("The prompt is empty.");

  if (s.source === "transcript") {
    const why = "New run, inputs differ. This step is from before the Studio: the files, tools and earlier messages it had are not stored. Only its prompt was sent again, and the model could not edit files.";
    const { step, reply } = await runStep({ model: id, prompt: change.prompt ?? s.promptText, params: { timeoutMs: 10 * 60_000, ...params }, signal: ctx.signal, onEvent: ctx.log }, { videoId: ctx.videoId, visibility: vis, role: s.role, scope: s.scope, jobId: ctx.jobId, parentId: s.id, title: `New run, inputs differ: ${s.title}`, extra: { inputsDiffer: true, why, changed: keys[0] ?? "nothing" }, source: ctx });
    if (reply.status !== "ok") throw new Error(reply.error ?? "The model call failed."); return { aiStepIds: [step.id], message: why };
  }
  if (recipeOf(s)) {
    const c = await ctxAt(ctx, (s.params.base as StepMeta["base"])?.version); ctx.on("Same inputs, one change", keys[0] ?? "another try");
    const { res, dir, note, start, from } = await again(s, id, c, { jobId: ctx.jobId, prompt: change.prompt === undefined ? undefined : await maskText(change.prompt), params, meta: { jobId: ctx.jobId, extra: { changed: keys[0] ?? "nothing" } } });
    if (!res.ok) { if (res.question) return { aiStepIds: [res.step.id], message: `The AI asks: ${res.question}` }; throw new Error(res.error); }
    const old = notesBefore(s); await guardLocks(c, dir); // the earlier notes of the job are built again too
    ctx.on("Build"); const b = await c.engine.buildFrom(dir, ctx.videoId, c.base, ctx.on, ctx.signal);
    // The earlier notes of the job are one commit here: they and this note are told apart by what each commit changes
    const pieces: Piece[] = [...(from !== start ? [{ noteIds: old.notes.map((n) => n.id), commit: from }] : []), { noteIds: [note.id], commit: res.commit }], credits = await credit(c, dir, start, pieces, b.changes);
    return { version: b.version, changes: markChanges(b.changes, [...old.notes, note], [...old.results.map((r) => ({ ...r, commit: from })), { noteId: note.id, outcome: "done", kind: res.kind, commit: res.commit, reply: res.reply, stepIds: [res.step.id], tries: 1 }], c.manifest, ctx.locks, credits), aiStepIds: [res.step.id], message: res.reply };
  }
  const imgs = imagesOf(s); if (imgs.length && !seesImages(id)) throw new Error(`${model(id).label} cannot see pictures, and this step has one.`);
  const { step, reply } = await runStep({ model: id, system: s.systemText, prompt: change.prompt ?? s.promptText, images: imgs, params: { timeoutMs: 10 * 60_000, ...sent(s), ...params }, signal: ctx.signal, onEvent: ctx.log },
    { videoId: ctx.videoId, visibility: vis, role: s.role, scope: s.scope, title: s.title, jobId: ctx.jobId, parentId: s.id, componentIds: s.params.componentIds as string[], filesGiven: ((s.params.filesGiven ?? []) as Built["files"]).filter((f) => f.why !== "frame"), base: s.params.base as StepMeta["base"], extra: { promptParts: s.params.promptParts, line: s.params.line, kind: s.params.kind, changed: keys[0] ?? "nothing" }, source: ctx });
  if (reply.status !== "ok") throw new Error(reply.error ?? "The model call failed."); return { aiStepIds: [step.id] };
}
