// Every AI call in the Studio goes through runStep(), and every call is stored by record().
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { AiStepFull, ScriptLine } from "../../shared/types.ts";
import { assertAllowed, callModel, model } from "./models.ts";
import { data, newId, put, putBlob, sha, stepPath } from "./store.ts";
import type { ModelReply, ModelRequest, RunnerCtx, StepMeta } from "./types.ts";

// A second net under ingest's mask().
const SECRETS: [RegExp, string][] = [
  [/\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|hf_[A-Za-z0-9]{20,}|glpat-[\w-]{16,})/g, "[secret]"],
  [/\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}/g, "[secret]"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[secret]"],
  [/\b(Bearer\s+)[\w.~+/-]{16,}=*/gi, "$1[secret]"],
  [/((?:api[_-]?key|secret|token|passw(?:or)?d)["']?\s*[:=]\s*["']?)(?!\[secret\])[^\s"',;]{12,}/gi, "$1[secret]"],
];
let ingestMask: ((t: string) => string) | null | undefined;
async function loadMask() {
  if (ingestMask !== undefined) return;
  const p = join(import.meta.dir, "../ingest/index.ts");
  try { ingestMask = existsSync(p) ? ((await import(p)) as { mask: (t: string) => string }).mask ?? null : null; } catch { ingestMask = null; }
}
export const maskLocal = (t: string, rules = SECRETS) => rules.reduce((s, [re, to]) => s.replace(re, to), t);
export async function maskText(t: string) { await loadMask(); return ingestMask ? maskLocal(ingestMask(t), SECRETS.slice(0, -1)) : maskLocal(t); }
async function maskDeep<T>(x: T): Promise<T> {
  if (typeof x === "string") return await maskText(x) as T;
  if (Array.isArray(x)) return await Promise.all(x.map(maskDeep)) as T;
  if (x && typeof x === "object") return Object.fromEntries(await Promise.all(Object.entries(x).map(async ([k, v]) => [k, await maskDeep(v)]))) as T;
  return x;
}

const preview = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 240);
// The server keeps an index of steps in studio.db. Without it (tests, scripts) the file alone is written.
let saveRow: ((s: AiStepFull, videoId?: string) => void) | null | undefined;
async function dbSave() {
  if (saveRow !== undefined) return saveRow; const p = join(import.meta.dir, "../db.ts");
  try { saveRow = existsSync(p) ? ((await import(p)) as { recordStep: typeof saveRow & {} }).recordStep ?? null : null; } catch { saveRow = null; }
  return saveRow;
}
/** Store one step: steps/<id>.json and the row in studio.db. Secrets are masked here too, whoever calls it. */
export async function record(step: AiStepFull): Promise<AiStepFull> {
  const s = await maskDeep(step);
  s.prompt = { chars: s.promptText.length, preview: preview(s.promptText) }; s.output = { chars: s.outputText.length, preview: preview(s.outputText) };
  const save = await dbSave();
  if (save) save(s, s.params.videoId as string | undefined); else put(stepPath(s.id), JSON.stringify(s));
  return s;
}

/** Call a model and record it. A refused, failed or cancelled call is recorded as well. */
export async function runStep(req: ModelRequest, meta: StepMeta): Promise<{ step: AiStepFull; reply: ModelReply }> {
  assertAllowed(req.model, meta.videoId, meta.visibility); // before anything is read or sent
  // Mask BEFORE sending, so the record is exactly what the model got
  const prompt = await maskText(req.prompt), system = req.system === undefined ? undefined : await maskText(req.system);
  const id = newId("run"), start = new Date();
  const pics = (req.images ?? []).map((f) => { const b = readFileSync(f); return { path: putBlob(b, extname(f).slice(1) || "jpg"), why: "frame", hash: sha(b) }; });
  const call = meta.source?.call ?? callModel;
  let reply: ModelReply;
  try { reply = await call({ ...req, prompt, system, images: pics.map((p) => p.path) }); }
  catch (e) { reply = { text: "", served: "unknown", status: "failed", error: String((e as Error).message ?? e), ms: Date.now() - start.getTime(), harness: "none" }; }
  const raw = reply.raw ? put(join(data(), "runner/raw", `${id}.txt`), await maskText(reply.raw)) : undefined;
  const { timeoutMs, ...params } = req.params ?? {};
  const step = await record({
    id, source: "recorder", parentId: meta.parentId, experimentId: meta.experimentId, jobId: meta.jobId, role: meta.role, title: meta.title, scope: meta.scope ?? "part",
    model: reply.served === "unknown" ? req.model : reply.served, harness: reply.harness, start: start.toISOString(), end: new Date().toISOString(), ms: reply.ms, tokens: reply.tokens,
    prompt: { chars: 0, preview: "" }, output: { chars: 0, preview: "" },
    params: { ...params, timeoutMs, requestedModel: req.model, servedModel: reply.served, where: model(req.model).where, videoId: meta.videoId, visibility: meta.visibility, noteId: meta.noteId, componentIds: meta.componentIds,
      agent: !!req.cwd, filesGiven: [...(meta.filesGiven ?? []), ...pics], base: meta.base, rawFile: raw, error: reply.error, ...reply.meta, ...meta.extra },
    filesRead: reply.filesRead ?? [], filesWritten: [], status: reply.status,
    requestedModel: req.model, filesGiven: [...(meta.filesGiven ?? []), ...pics], baseVersion: meta.base?.version, baseCommit: meta.base?.commit,
    promptText: prompt, systemText: system, outputText: reply.text, edits: [],
  });
  meta.source?.onStep?.(step);
  return { step, reply };
}
/** Add what is known only later (the edits, or why the result was refused) to a stored step. */
export async function amend(step: AiStepFull, p: Partial<Pick<AiStepFull, "edits" | "filesWritten" | "status">> & { params?: Record<string, unknown> }, source?: StepMeta["source"]) {
  Object.assign(step, p, { params: { ...step.params, ...p.params } });
  const s = await record(step); source?.onStep?.(s); return s;
}

/** New voice takes, made by the engine and recorded like any other model call. */
export async function runTakes(o: { videoId: string; base: string; line: number; n: number; text?: string; engine?: string; noteId?: string; parentId?: string; experimentId?: string }, ctx: RunnerCtx): Promise<ScriptLine["takes"]> {
  if (o.engine && !model(o.engine).can.includes("tts")) throw new Error(`${model(o.engine).label} is not a voice.`);
  if (o.engine) assertAllowed(o.engine, o.videoId, ctx.private ? "private" : ctx.manifest.visibility); // before the words are given to a voice
  const start = new Date(), line = ctx.manifest.script.find((l) => l.n === o.line), had = new Set(line?.takes.map((t) => t.id)); let takes: ScriptLine["takes"] = [], error: string | undefined;
  try { takes = await ctx.engine.makeTakes(o.videoId, o.base, o.line, o.n, { text: o.text, engine: o.engine }, ctx.on, ctx.signal); return takes; }
  catch (e) { error = String((e as Error).message ?? e); throw e; }
  finally {
    const made = takes.filter((t) => !had.has(t.id)), engines = [...new Set(made.map((t) => t.engine).filter(Boolean))].join(" + ");
    const step = await record({ id: newId("run"), source: "recorder", parentId: o.parentId, experimentId: o.experimentId, jobId: ctx.jobId, role: "voice", title: `Voice takes for line ${o.line}`, scope: "part", model: engines || o.engine || "not recorded", harness: "engine makeTakes",
      start: start.toISOString(), end: new Date().toISOString(), ms: Date.now() - start.getTime(), prompt: { chars: 0, preview: "" }, output: { chars: 0, preview: "" }, filesRead: [], filesWritten: made.map((t) => t.file), status: ctx.signal.aborted ? "cancelled" : error ? "failed" : "ok", requestedModel: o.engine, baseVersion: o.base,
      params: { requestedModel: o.engine ?? "engine default", takes: o.n, seeds: made.map((t) => t.seed ?? null), videoId: o.videoId, visibility: ctx.private ? "private" : ctx.manifest.visibility, noteId: o.noteId, componentIds: ctx.manifest.components.filter((c) => c.kind === "voice" && c.line === o.line).map((c) => c.id), base: { version: o.base }, voice: { line: o.line, text: o.text }, error },
      promptText: o.text ?? line?.spoken ?? "", outputText: JSON.stringify(made, null, 1), edits: [] });
    ctx.onStep?.(step);
  }
}
