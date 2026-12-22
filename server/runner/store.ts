// Where the runner keeps its files. Everything is under DATA; tests set STUDIO_DATA to a temp folder.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AiStepFull, VideoManifest } from "../../shared/types.ts";
import { DATA } from "../util.ts";

export const data = DATA;
export const newId = (p: string) => `${p}_${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;
export const sha = (x: string | Uint8Array) => createHash("sha256").update(x).digest("hex");
/** Ids go into file names, so only plain characters are allowed. */
export const safeId = (id: string) => { if (!/^[\w.:-]{1,120}$/.test(id) || id.includes("..")) throw new Error(`Bad id: ${id.slice(0, 40)}`); return id; };

/** Write to a temp name first, so a crash never leaves half a file. */
export function put(path: string, body: string | Uint8Array) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  writeFileSync(tmp, body); renameSync(tmp, path); return path;
}
export const readJson = <T>(path: string): T | null => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as T : null;

/** Content-addressed copies of inputs (frames, earlier edits), so a re-run gets exactly the same ones. */
export function putBlob(body: string | Uint8Array, ext: string) { const p = join(data(), "runner/blobs", `${sha(body)}.${ext}`); if (!existsSync(p)) put(p, body); return p; }

export const stepPath = (id: string) => join(data(), "steps", `${safeId(id)}.json`);
export const getStep = (id: string) => readJson<AiStepFull>(stepPath(id));
export const getManifest = (id: string) => readJson<VideoManifest>(join(data(), "manifests", `${safeId(id)}.json`));
export function recorderSteps(filter: (s: AiStepFull) => boolean): AiStepFull[] {
  const dir = join(data(), "steps"); if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.startsWith("run_") && f.endsWith(".json")).map((f) => readJson<AiStepFull>(join(dir, f))!).filter((s) => s && filter(s)).sort((a, b) => a.start.localeCompare(b.start));
}
