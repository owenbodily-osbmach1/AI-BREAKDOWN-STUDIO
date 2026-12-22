// Checks after every AI run. A failed check gives a plain reason; the run's edits are then undone and other notes stay.
import { existsSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { changedSince, isCode, type Hunk, type Snapshot } from "./git.ts";
import { run } from "./proc.ts";

export const LIMITS = { files: 12, lines: 800, bytes: 200_000 };
export const SCRATCH = ".studio-ai"; // the runner's own folder in a workspace; never part of a version
// Files of the Studio itself inside a workspace. The agent must not change how overrides are read.
const PROTECTED = /(^|\/)(\.git|\.claude|\.studio[^/]*|studio[-_.][^/]*|[^/]*overrides?[^/]*|node_modules|package\.json|bun\.lock|bunfig\.toml|tsconfig\.json)(\/|$)/i;

/** Only code and JSON may change: no links, no media, no Studio files. */
export function checkFiles(dir: string, before: Snapshot, after: Snapshot): { files: string[]; error?: string } {
  const files = changedSince(before, after).filter((f) => !f.startsWith(`${SCRATCH}/`));
  const bad = (f: string) => {
    const was = before.get(f)?.[0], p = join(dir, f), s = existsSync(p) || after.has(f) ? lstatSync(p) : null;
    if (was === "l" || s?.isSymbolicLink()) return `${f} is a link to a shared file`;
    if (PROTECTED.test(f)) return `${f} belongs to the Studio or to the setup`;
    if (!isCode(f)) return `${f} is not a code or data file`;
    if (s && s.nlink > 1) return `${f} is shared with another folder`;
    if (s && s.size > 2_000_000) return `${f} is too large`;
    return null;
  };
  const why = files.map(bad).find(Boolean);
  if (why) return { files, error: `The AI changed a file it may not change: ${why}.` };
  if (files.length > LIMITS.files) return { files, error: `The AI changed ${files.length} files. The limit is ${LIMITS.files} for one note.` };
  return { files };
}
export function checkSize(h: Hunk[]): string | null {
  const lines = h.reduce((n, x) => n + (x.before?.split("\n").length ?? 0) + x.after.split("\n").length, 0), bytes = h.reduce((n, x) => n + x.after.length, 0);
  return lines > LIMITS.lines || bytes > LIMITS.bytes ? `The change is too large for one note: ${lines} lines, ${Math.round(bytes / 1000)} kB. The limit is ${LIMITS.lines} lines.` : null;
}

// The build later RUNS this code with the owner's rights. So new code may not start programs, use the network, read secrets or reach other folders.
const RISKY: [RegExp, string][] = [
  [/child_process|Bun\.(spawn|spawnSync|\$|serve|connect|listen|udpSocket)|\bimport\s*\{[^}]*(\$|spawn|serve)[^}]*\}\s*from\s*["']bun["']|\$`|\bsubprocess\b|\bos\.(system|popen|exec|spawn)|\bexecSync?\b|\bpty\b/g, "starts another program"],
  [/\bfetch\s*\(|\bWebSocket\b|\bEventSource\b|XMLHttpRequest|node:(net|http|https|dgram|tls|dns)|["'](net|http|https|dgram|tls|dns|http2)["']|\burllib\b|\brequests\.|\bsocket\b|https?:\/\//g, "uses the network"],
  [/\beval\s*\(|new\s+Function\b|\bimport\s*\(|\brequire\s*\(|__import__|\bexec\s*\(|\bcompile\s*\(|process\.binding|\bbun:ffi\b|\bctypes\b|\bVM?Script\b|node:(vm|module|worker_threads|inspector)/g, "loads code at run time"],
  [/process\.env|Bun\.env|import\.meta\.env|os\.environ|getenv/g, "reads environment settings"],
  [/["'`](\/(home|etc|root|mnt|proc|sys|var|tmp|usr|opt|run|dev|media)\b|~\/)|\.ssh\b|\.claude\b|homedir\s*\(/g, "uses a path outside the workspace"],
  [/\b(rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|rmtree|symlink|symlinkSync|link|linkSync|chmodSync|chmod|renameSync)\s*\(|\bos\.(remove|rename|link|chmod)/g, "deletes, moves or links files"],
  [/(\.\.\/){3,}/g, "goes above the workspace folder"],
];
/** New risky code only: what was already in the file before the run does not count. */
export function checkRisk(h: Hunk[]): string | null {
  for (const [re, what] of RISKY) {
    const count = (t?: string) => { const m = new Map<string, number>(); for (const x of t?.match(re) ?? []) m.set(x, (m.get(x) ?? 0) + 1); return m; };
    const files = new Set(h.map((x) => x.file));
    for (const f of files) {
      if (/\.(json|txt|md)$/i.test(f)) continue;
      const mine = h.filter((x) => x.file === f), old = count(mine.map((x) => x.before ?? "").join("\n")), now = count(mine.map((x) => x.after).join("\n"));
      for (const [k, n] of now) if (n > (old.get(k) ?? 0)) return `The new code in ${f} ${what} (${k.trim().slice(0, 40)}). That is not allowed for an AI change.`;
    }
  }
  return null;
}

const TSC = resolve(import.meta.dir, "../../node_modules/typescript/bin/tsc"), TYPES = resolve(import.meta.dir, "../../node_modules/@types");
/** Type errors as "file: message" without line numbers, so errors that were already there can be subtracted. */
async function tscErrors(dir: string, files: string[]): Promise<string[]> {
  if (!files.length) return [];
  const r = await run(["bun", TSC, "--noEmit", "--pretty", "false", "--skipLibCheck", "--allowImportingTsExtensions", "--module", "esnext", "--moduleResolution", "bundler", "--target", "es2022", "--lib", "es2022,dom", "--strict", "false", "--types", "bun", "--typeRoots", TYPES, ...files.map((f) => `./${f}`)], { cwd: dir, timeoutMs: 120_000 });
  if (r.timedOut) throw new Error("The type check did not finish in 2 minutes.");
  const errs = r.out.split("\n").filter((l) => /error TS\d+/.test(l)); if (r.code !== 0 && !errs.length) throw new Error(`The type check did not run: ${(r.err || r.out).slice(0, 200)}`);
  return errs.map((l) => l.replace(/\(\d+,\d+\)/, ""));
}
export async function codeErrors(dir: string, files: string[]): Promise<string[]> {
  const here = files.filter((f) => existsSync(join(dir, f))), errs: string[] = [];
  for (const f of here) {
    if (f.endsWith(".json")) { try { JSON.parse(await Bun.file(join(dir, f)).text()); } catch (e) { errs.push(`${f}: not valid JSON: ${(e as Error).message}`); } }
    const cmd = f.endsWith(".py") ? ["python3", "-I", "-c", "import ast,sys; ast.parse(open(sys.argv[1]).read())", f] : f.endsWith(".sh") ? ["bash", "-n", f] : null;
    if (cmd) { const r = await run(cmd, { cwd: dir, timeoutMs: 20_000 }); if (r.code) errs.push(`${f}: ${r.err.trim().split("\n").slice(-3).join(" ")}`); }
  }
  return [...errs, ...await tscErrors(dir, here.filter((f) => /\.(ts|tsx|mjs|js)$/.test(f)))];
}
/** Errors that were not there before this run. */
export const newErrors = (before: string[], after: string[]) => { const left = [...before]; return after.filter((e) => { const i = left.indexOf(e); if (i >= 0) { left.splice(i, 1); return false; } return true; }); };
