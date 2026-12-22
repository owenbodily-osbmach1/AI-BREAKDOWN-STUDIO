// The models the Studio can use, whether they answer right now, and one function to call any of them.
// Not exported from index.ts: all Studio code goes through runStep() in recorder.ts, so every call is recorded.
import { readFileSync } from "node:fs";
import { config } from "../config.ts";
import { callClaude, claudeReady } from "./claude.ts";
import type { ModelInfo, ModelReply, ModelRequest } from "./types.ts";

const CONF = new Map(config().models.map((m) => [m.id, m]));
/** From studio.config.json, in that order: the first one that a video may use is the usual one. */
export const MODELS: ModelInfo[] = config().models.map(({ id, label, where, can }) => ({ id, label, where, can }));
export const model = (id: string) => { const m = MODELS.find((x) => x.id === id); if (!m) throw new Error(`Unknown model: ${id}. The models are listed in studio.config.json.`); return m; };
const first = (what: string, can: "code" | "tts", where?: "local") => { const m = MODELS.find((x) => x.can.includes(can) && (!where || x.where === where)); if (!m) throw new Error(`${what} Add one to studio.config.json.`); return m.id; };
export const defaultCode = () => first("There is no model that can change a video.", "code");
export const defaultPrivate = () => first("This video is private, and there is no local model for it.", "code", "local");
/** True for a model that edits files itself in the private copy. The others get the file text and answer with edits. */
export const isAgent = (id: string) => { model(id); return CONF.get(id)!.kind === "claude-cli"; };
export const seesImages = (id: string) => isAgent(id) || !!CONF.get(id)!.images;

/** Private videos never leave this network. Anything that is not clearly "public" counts as private. */
export class PrivateVideoError extends Error { constructor(id: string) { super(`This video is private. ${model(id).label} runs in the cloud, so it was not used. Pick a local model.`); } }
export function assertAllowed(modelId: string, videoId: string, visibility: "public" | "private" | undefined) {
  if (model(modelId).where === "cloud" && visibility !== "public") throw new PrivateVideoError(modelId);
}

const keyOf = (id: string) => { const k = CONF.get(id)?.apiKeyEnv; return k ? process.env[k] : undefined; };
const headers = (id: string): Record<string, string> => ({ "content-type": "application/json", ...(keyOf(id) ? { authorization: `Bearer ${keyOf(id)}` } : {}) });
/** Ask every model server. A model that does not answer stays in the list as unavailable, with the reason. */
export async function listModels(): Promise<ModelInfo[]> {
  let claude: ReturnType<typeof claudeReady> | undefined;
  const ask = async (id: string): Promise<{ ok: boolean; why?: string }> => {
    const c = CONF.get(id)!, want = c.served ?? c.id;
    if (c.kind === "claude-cli") return (claude ??= claudeReady());
    if (c.kind === "voice") return { ok: true }; // the project's `takes` command says at run time if it does not know the voice
    if (c.apiKeyEnv && !keyOf(id)) return { ok: false, why: `The variable ${c.apiKeyEnv} is not set where the Studio runs.` };
    try {
      const r = await fetch(`${c.url}/v1/models`, { headers: headers(id), signal: AbortSignal.timeout(4000) }); if (!r.ok) return { ok: false, why: `The server answers ${r.status}.` };
      const j = await r.json() as { data?: { id: string }[] }; return j.data?.some((m) => m.id === want) ? { ok: true } : { ok: false, why: `The server answers, but it does not list ${want}.` };
    } catch { return { ok: false, why: "The server does not answer." }; }
  };
  await Promise.all(MODELS.map(async (m) => { const s = await ask(m.id); m.available = s.ok; m.why = s.ok ? undefined : s.why; }));
  return MODELS;
}

const busy: Record<string, number> = {}, waiting: Record<string, (() => void)[]> = {};
async function slot<T>(id: string, max: number, fn: () => Promise<T>): Promise<T> {
  if ((busy[id] ?? 0) >= max) await new Promise<void>((r) => (waiting[id] ??= []).push(r)); else busy[id] = (busy[id] ?? 0) + 1;
  try { return await fn(); } finally { const next = waiting[id]?.shift(); if (next) next(); else busy[id]--; }
}
async function callHttp(req: ModelRequest): Promise<ModelReply> {
  const e = CONF.get(req.model)!, want = e.served ?? e.id, t0 = performance.now(), harness = "direct request";
  const fail = (error: string, status: ModelReply["status"] = "failed"): ModelReply => ({ text: "", served: "unknown", status, error, ms: Math.round(performance.now() - t0), harness });
  if (req.images?.length && !e.images) return fail("This model cannot see pictures.");
  const user = req.images?.length ? [...req.images.map((f) => ({ type: "image_url", image_url: { url: `data:image/${f.endsWith(".png") ? "png" : "jpeg"};base64,${readFileSync(f).toString("base64")}` } })), { type: "text", text: req.prompt }] : req.prompt;
  const p = req.params ?? {}, timeout = AbortSignal.timeout(p.timeoutMs ?? 5 * 60_000);
  const body = { model: want, messages: [...(req.system ? [{ role: "system", content: req.system }] : []), { role: "user", content: user }], max_tokens: p.maxTokens ?? 16_000,
    temperature: p.temperature ?? 0.4, ...(p.seed !== undefined ? { seed: p.seed } : {}), ...(p.effort === "none" && e.where === "local" ? { chat_template_kwargs: { enable_thinking: false } } : {}) };
  try {
    const r = await fetch(`${e.url}/v1/chat/completions`, { method: "POST", headers: headers(req.model), body: JSON.stringify(body), signal: req.signal ? AbortSignal.any([req.signal, timeout]) : timeout });
    const raw = await r.text(); if (!r.ok) return fail(`The model server answered ${r.status}: ${raw.slice(0, 200)}`);
    const j = JSON.parse(raw), c = j.choices?.[0], u = j.usage ?? {}, text = String(c?.message?.content ?? ""), cached = u.prompt_tokens_details?.cached_tokens ?? 0;
    const served = String(j.model ?? want), ours = served === want || served.startsWith(want); // some servers add a date to the name
    const error = !ours ? `Asked for ${want}, but ${served} answered.` : c?.finish_reason === "length" ? "The answer was cut off at the length limit." : !text.trim() ? "The model gave an empty answer." : undefined;
    return { text, served: ours ? req.model : served, status: error ? "failed" : "ok", error, ms: Math.round(performance.now() - t0), harness, raw, tokens: { in: (u.prompt_tokens ?? 0) - cached, out: u.completion_tokens ?? 0, cacheRead: cached, cacheWrite: 0 }, meta: { finish: c?.finish_reason, temperature: body.temperature, maxTokens: body.max_tokens } };
  } catch (x) {
    return req.signal?.aborted ? fail("Stopped.", "cancelled") : fail(timeout.aborted ? "No answer in time." : `The model server does not answer (${String((x as Error).message).slice(0, 120)}).`);
  }
}
export async function callModel(req: ModelRequest): Promise<ModelReply> {
  const m = model(req.model);
  if (m.can.includes("tts")) throw new Error("Voices go through makeTakes, not through callModel.");
  if (isAgent(m.id)) return callClaude(req);
  if (req.cwd) throw new Error("This model cannot use file tools. Give them the file text.");
  return slot(m.id, CONF.get(m.id)!.parallel ?? 1, () => callHttp(req));
}
