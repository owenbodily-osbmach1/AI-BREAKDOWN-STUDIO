/** Runs one command of a project: writes only in its own folder, no network unless studio.json asks for it, and a clean environment. */
import fs from "node:fs";
import path from "node:path";
import type { On } from "../modules.ts";
import type { ProjectFile } from "./project.ts";

const JAIL = path.join(import.meta.dir, "jail.ts");
export interface RunOptions { dir: string; project: ProjectFile; vars?: Record<string, string | number | undefined>; on?: On; step?: string; signal?: AbortSignal }
/** "{name}" in a word is replaced. A word that is only an unset placeholder goes away, and so does the "--flag" before it. */
export function fill(cmd: string[], vars: RunOptions["vars"] = {}): string[] {
  const out: string[] = [];
  for (const w of cmd) { const only = w.match(/^\{(\w+)\}$/); if (only && vars[only[1]] === undefined) { if (out.at(-1)?.startsWith("--")) out.pop(); continue; } out.push(w.replace(/\{(\w+)\}/g, (all, k) => (vars[k] === undefined ? all : String(vars[k])))); }
  return out;
}
export async function runCommand(cmd: string[], o: RunOptions): Promise<string> {
  const args = fill(cmd, o.vars), tmp = path.join(o.dir, ".studio-tmp"); fs.mkdirSync(tmp, { recursive: true });
  const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/", LANG: "C.UTF-8", TMPDIR: tmp };
  for (const k of o.project.sandbox.env) if (process.env[k] !== undefined) env[k] = process.env[k]!; else throw new Error(`studio.json asks for the variable ${k}, but it is not set where the Studio runs.`);
  let full: string[];
  if (process.env.STUDIO_NO_SANDBOX === "1") full = args;
  else if (process.platform === "linux") full = [process.execPath, JAIL, o.project.sandbox.network ? "net" : "nonet", o.dir, "--", ...args];
  else throw new Error("The sandbox for builds needs Linux. Put STUDIO_NO_SANDBOX=1 in the .env file of the Studio to build without it: AI-written code then runs with all your rights.");
  const p = Bun.spawn(full, { cwd: o.dir, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" }), stop = () => p.kill(); o.signal?.addEventListener("abort", stop, { once: true });
  const tail: string[] = [], keep = (l: string) => { tail.push(l); if (tail.length > 40) tail.shift(); };
  const read = async (s: ReadableStream<Uint8Array>) => { let all = "", buf = ""; const d = new TextDecoder(); for await (const c of s as any) { buf += d.decode(c, { stream: true }); for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) { const l = buf.slice(0, i); if (l.trim()) keep(l); const m = l.match(/^studio: (.+)$/); if (m && o.on) o.on(o.step ?? "Build", m[1]); if (all.length < 1e6) all += `${l}\n`; } } if (buf.trim()) keep(buf); return all + buf; };
  try {
    const [out] = await Promise.all([read(p.stdout), read(p.stderr)]), code = await p.exited;
    if (o.signal?.aborted) throw Object.assign(new Error("Stopped."), { name: "AbortError" });
    if (code) throw new Error(`"${args.slice(0, 3).join(" ")}" failed (exit ${code}): ${tail.join("\n").slice(-3000)}`);
    return out;
  } finally { o.signal?.removeEventListener("abort", stop); fs.rmSync(tmp, { recursive: true, force: true }); }
}
