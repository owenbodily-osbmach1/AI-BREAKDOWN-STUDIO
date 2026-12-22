// Start one program with an argument list (never a shell) in its own process group, and stop the whole group.
import { closure, sameProcess, type Pid } from "../proc.ts";

/** The only variables a child gets. A Studio started from a Claude session would otherwise pass on its tokens. */
export function childEnv(): Record<string, string> {
  const e: Record<string, string> = { TERM: "dumb" };
  for (const k of ["PATH", "HOME", "LANG", "TERM"]) if (process.env[k]) e[k] = process.env[k]!;
  return e;
}
const sig = (p: Pid, s: NodeJS.Signals) => { if (sameProcess(p)) try { process.kill(p.pid, s); } catch { /* already gone */ } };
/** Ask politely (SIGINT, so Claude can still report its tokens), then SIGTERM, then SIGKILL. The tree is the process, all below it,
 *  and everything in the session that `setsid` made for it, so a child that was reparented is ended too. (Stop of a job also ends the ones that made a new session: server/proc.ts.) */
export async function stopTree(pid: number, graceMs = 3000) {
  const leaders = new Set<number>(), seen = new Map<number, Pid>(), grow = () => { for (const [k, v] of closure([pid, ...[...seen.values()].filter(sameProcess).map((p) => p.pid)], leaders)) if (!seen.has(k)) seen.set(k, v); };
  const alive = () => { grow(); return [...seen.values()].filter(sameProcess); };
  for (const s of ["SIGINT", "SIGTERM", "SIGKILL"] as const) {
    for (const p of alive()) sig(p, s);
    for (const end = Date.now() + graceMs; Date.now() < end && alive().length;) { await Bun.sleep(50); if (s === "SIGKILL") for (const p of alive()) sig(p, s); }
    if (!alive().length) return;
  }
}

export interface RunOut { code: number; out: string; err: string; timedOut: boolean; cancelled: boolean; ms: number }
export async function run(argv: string[], o: { cwd: string; stdin?: string; timeoutMs?: number; signal?: AbortSignal; onLine?: (l: string) => void; env?: Record<string, string> }): Promise<RunOut> {
  if (o.signal?.aborted) return { code: -1, out: "", err: "", timedOut: false, cancelled: true, ms: 0 };
  const t0 = performance.now();
  // `setsid --wait` = own session, and the child's exit code comes back to us
  const p = Bun.spawn(["setsid", "--wait", ...argv], { cwd: o.cwd, env: o.env ?? childEnv(), stdin: o.stdin === undefined ? "ignore" : new Blob([o.stdin]), stdout: "pipe", stderr: "pipe" });
  let timedOut = false, cancelled = false, stopping: Promise<void> | undefined;
  const timer = setTimeout(() => { timedOut = true; stopping = stopTree(p.pid); }, o.timeoutMs ?? 60_000);
  const abort = () => { cancelled = true; stopping = stopTree(p.pid); };
  o.signal?.addEventListener("abort", abort, { once: true });
  let out = "", rest = ""; const dec = new TextDecoder();
  const errP = new Response(p.stderr).text();
  for await (const c of p.stdout as unknown as AsyncIterable<Uint8Array>) {
    const s = dec.decode(c, { stream: true }); out += s;
    if (o.onLine) { rest += s; const ls = rest.split("\n"); rest = ls.pop()!; for (const l of ls) if (l) o.onLine(l); }
  }
  if (rest && o.onLine) o.onLine(rest);
  const code = await p.exited; clearTimeout(timer); o.signal?.removeEventListener("abort", abort); await stopping;
  return { code, out, err: await errP, timedOut, cancelled, ms: Math.round(performance.now() - t0) };
}
