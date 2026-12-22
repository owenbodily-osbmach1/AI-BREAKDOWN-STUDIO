// Git for one private workspace. Only the server runs git; the agent has no shell.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { run } from "./proc.ts";

// No hooks, no signing, no outside config: nothing in the workspace can make git run a program
const BASE = ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "commit.gpgsign=false", "-c", "core.quotepath=false", "-c", "core.attributesFile=/dev/null", "-c", "user.name=AI Breakdown Studio", "-c", "user.email=studio@localhost"];
/** A build can write in .git, and a "filter" or an "include" in its config would make git run a program outside the sandbox. So only the plain lines that `git init` writes are accepted. */
const PLAIN = /^\s*$|^\[(core|extensions)\]$|^\s+(repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|precomposeunicode|objectformat|refstorage) = \w+$/i;
function checkRepo(dir: string) {
  const g = join(dir, ".git"), s = lstatSync(g, { throwIfNoEntry: false }); if (!s) return;
  if (!s.isDirectory() || existsSync(join(g, "commondir")) || (existsSync(join(g, "config")) && !readFileSync(join(g, "config"), "utf8").split("\n").every((l) => PLAIN.test(l)))) throw new Error("The .git folder of this private copy was changed, so it was not used. Start the job again.");
}
export async function git(dir: string, args: string[], o: { stdin?: string; ok?: number[] } = {}): Promise<string> {
  checkRepo(dir);
  const r = await run([...BASE, ...args], { cwd: dir, stdin: o.stdin, timeoutMs: 60_000 });
  if (r.code !== 0 && !o.ok?.includes(r.code)) throw new Error(`git ${args[0]} failed: ${(r.err || r.out).trim().slice(0, 400)}`);
  return r.out;
}
export const head = async (dir: string) => (await git(dir, ["rev-parse", "HEAD"])).trim();

const SKIP = new Set([".git", "node_modules"]);
export type Snapshot = Map<string, string>;
const HASH_MAX = 64_000_000; // larger files (renders) are compared by size, time and inode only
/** Link state, size and content hash of every file, so a change to a file that git ignores is seen as well, and a file written again with the same content is not a change. Links are not followed. */
export function snapshot(dir: string, out: Snapshot = new Map(), at = dir): Snapshot {
  for (const n of readdirSync(at)) {
    if (SKIP.has(n)) continue; const p = join(at, n), s = lstatSync(p);
    if (s.isDirectory()) snapshot(dir, out, p);
    else if (s.isSymbolicLink()) out.set(relative(dir, p), `l:${readlinkSync(p)}`);
    else out.set(relative(dir, p), `f:${s.size}:${s.isFile() && s.size <= HASH_MAX ? Bun.hash(readFileSync(p)).toString(36) : `${s.mtimeMs}:${s.ino}`}${s.nlink > 1 ? `:n${s.nlink}:${s.ino}` : ""}`); // a hard link to another file is a change, even with the same content
  }
  return out;
}
export const changedSince = (before: Snapshot, after: Snapshot) => [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k)).sort();

/** Make sure the workspace is its own repo with a clean start. The engine normally does this already. */
export async function ensureRepo(dir: string) {
  const top = (await git(dir, ["rev-parse", "--show-toplevel"], { ok: [128] })).trim();
  if (!top || realpathSync(top) !== realpathSync(dir)) {
    if (existsSync(join(dir, ".git"))) throw new Error("The workspace has a broken .git folder.");
    await git(dir, ["init", "-q"]); await commitCode(dir, "Start of this job");
  } else if ((await git(dir, ["status", "--porcelain"])).trim()) await commitCode(dir, "Start of this job");
  return head(dir);
}
const CODE = /\.(ts|tsx|js|mjs|json|py|sh|css|html|txt|md|ass|svg)$/i;
export const isCode = (p: string) => CODE.test(p);
/** Commit changed code and data files. Links and media are never added. */
export async function commitCode(dir: string, message: string, only?: string[]): Promise<string> {
  const z = (await git(dir, ["status", "--porcelain=v1", "-z", "-uall", "--no-renames"])).split("\0").filter(Boolean).map((l) => l.slice(3));
  const files = (only ?? z).filter((f) => z.includes(f) && isCode(f) && (!existsSync(join(dir, f)) || lstatSync(join(dir, f)).isFile()));
  if (files.length) await git(dir, ["add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"], { stdin: files.map((f) => `:(literal)${f}`).join("\0") });
  await git(dir, ["commit", "-q", "--allow-empty", "-m", message]); return head(dir);
}

export interface Hunk { file: string; before?: string; after: string; line: number }
/** The diff as git sees it. The model's own report of its changes is never used. */
export async function hunks(dir: string, from: string, to = "HEAD"): Promise<Hunk[]> {
  const out: Hunk[] = []; let file = "", line = 0, a: string[] = [], b: string[] = [];
  const flush = () => { if (a.length || b.length) out.push({ file, before: a.length ? a.join("\n") : undefined, after: b.join("\n"), line }); a = []; b = []; };
  let inHunk = false;
  for (const l of (await git(dir, ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "-U0", from, to])).split("\n")) {
    if (l.startsWith("diff --git ")) { flush(); inHunk = false; file = l.slice(l.lastIndexOf(" b/") + 3); }
    else if (l.startsWith("@@")) { flush(); inHunk = true; line = Number(l.match(/\+(\d+)/)?.[1] ?? 0); }
    else if (inHunk && l.startsWith("-")) a.push(l.slice(1)); else if (inHunk && l.startsWith("+")) b.push(l.slice(1));
  }
  flush(); return out;
}
export const patchText = (dir: string, from: string, to = "HEAD") => git(dir, ["diff", "--no-ext-diff", "--no-renames", "--binary", from, to]);
export const applyPatch = async (dir: string, patch: string) => { if (patch.trim()) await git(dir, ["apply", "--index", "-"], { stdin: patch }); };
const spare = (dir: string) => `${dir}.media-copy`;
/** Git does not keep sound and pictures, so the real (not linked) ones are copied once before the first AI run. Then an AI that overwrites one can be undone. */
export async function copyMedia(dir: string) {
  const to = spare(dir); if (existsSync(to)) return; mkdirSync(to);
  const known = new Set((await git(dir, ["ls-files", "-z"])).split("\0"));
  for (const [f, s] of snapshot(dir)) if (s[0] === "f" && !known.has(f)) { mkdirSync(dirname(join(to, f)), { recursive: true }); copyFileSync(join(dir, f), join(to, f)); }
}
export const dropMediaCopy = (dir: string) => rmSync(spare(dir), { recursive: true, force: true });
/** Back to a commit. Removes the new files that this run made and puts changed media back. */
export async function resetTo(dir: string, commit: string, before: Snapshot) {
  await git(dir, ["reset", "-q", "--hard", commit]);
  const now = snapshot(dir); for (const f of now.keys()) if (!before.has(f)) rmSync(join(dir, f), { force: true });
  for (const [f, s] of before) if (now.get(f) !== s) { const c = join(spare(dir), f); if (existsSync(c)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); copyFileSync(c, join(dir, f)); } }
}
/** Undo one commit on top of the others. False = it overlaps with a commit that stays. */
export async function revert(dir: string, commit: string): Promise<boolean> {
  try { await git(dir, ["revert", "--no-edit", commit]); return true; }
  catch { await git(dir, ["revert", "--abort"], { ok: [128, 1] }); return false; }
}
export const readText = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");
