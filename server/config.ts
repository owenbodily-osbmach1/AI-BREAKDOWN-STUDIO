/** The owner's settings: which models and voices there are, and where they run. File: studio.config.json (not in git), else studio.config.example.json.
 *  Secrets never go in that file: name an environment variable in `apiKeyEnv` and set it where the server starts. */
import fs from "node:fs";
import path from "node:path";
import { setModels, type ModelName } from "../shared/models.ts";

export type ModelKind = "claude-cli" | "openai" | "voice";
export interface ModelConfig extends ModelName {
  kind: ModelKind;            // claude-cli: headless Claude Code. openai: any /v1/chat/completions server. voice: a voice your project's `takes` command knows
  can: ("code" | "text" | "tts")[];
  url?: string;               // openai: the address without /v1
  served?: string;            // openai: the model name to send, when it is not the id
  apiKeyEnv?: string;         // openai: the NAME of the environment variable with the key
  images?: boolean;           // openai: true if the model can see pictures
  parallel?: number;          // openai: requests at the same time (default 1)
}
export interface StudioConfig { models: ModelConfig[]; timeZone?: string }

const ROOT = path.resolve(import.meta.dir, "..");
export const configFile = () => process.env.STUDIO_CONFIG ?? [path.join(ROOT, "studio.config.json"), path.join(ROOT, "studio.config.example.json")].find((f) => fs.existsSync(f))!;
function check(c: any, file: string): StudioConfig {
  const bad = (m: string): never => { throw new Error(`${path.basename(file)}: ${m}`); };
  if (!c || !Array.isArray(c.models) || !c.models.length) bad('"models" must be a list with at least one model');
  const seen = new Set<string>();
  const models = c.models.map((m: any, i: number): ModelConfig => {
    const at = `models[${i}]${typeof m?.id === "string" ? ` (${m.id})` : ""}`;
    if (typeof m?.id !== "string" || !/^[\w.:-]{1,80}$/.test(m.id)) bad(`${at}: "id" must be plain characters`); if (seen.has(m.id)) bad(`${at}: this id is used twice`); seen.add(m.id);
    if (!["claude-cli", "openai", "voice"].includes(m.kind)) bad(`${at}: "kind" must be claude-cli, openai or voice`);
    if (m.where !== "cloud" && m.where !== "local") bad(`${at}: "where" must be cloud or local. It decides whether a private video may use this model`);
    if (m.kind === "claude-cli" && m.where !== "cloud") bad(`${at}: Claude runs in the cloud, so "where" must be cloud`);
    if (m.kind === "openai" && !/^https?:\/\//.test(m.url ?? "")) bad(`${at}: "url" is missing`);
    if (m.apiKey !== undefined) bad(`${at}: do not put a key in this file. Use "apiKeyEnv" with the name of an environment variable`);
    return { ...m, label: String(m.label ?? m.id), can: m.kind === "voice" ? ["tts"] : Array.isArray(m.can) ? m.can : ["code", "text"] };
  });
  return { models, ...(typeof c.timeZone === "string" ? { timeZone: c.timeZone } : {}) };
}
let memo: { file: string; c: StudioConfig } | null = null;
/** Read once. Restart the server after a change. */
export function config(): StudioConfig {
  const file = configFile(); if (memo?.file === file) return memo.c;
  let j: unknown; try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { throw new Error(`${file} could not be read: ${(e as Error).message}`); }
  const c = check(j, file); memo = { file, c }; setModels(c.models); return c;
}
/** What the page needs before it draws. No addresses and no names of variables. */
export const publicConfig = () => { const c = config(); return { timeZone: c.timeZone, models: c.models.map(({ id, label, where, can }) => ({ id, label, where, can })) }; };
