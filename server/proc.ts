/**
 * proc — stop one job and every process it started, and attribute child processes to jobs.
 * A pid is only signalled when its start time (clock ticks since boot, /proc/<pid>/stat) is still the recorded one.
 *
 * Parent links alone are not enough: a child that is reparented (double fork, `setsid`, a shell that exits) has no link
 * to the job any more. So every process that a job starts is also marked, in three ways, and Stop ends all of them:
 *   1. a cgroup per job (a folder under the Studio's own cgroup) when the Studio may make one; nothing can leave it;
 *   2. the variable STUDIO_JOB_GROUP=<token> in its environment, which children inherit;
 *   3. its session and process group: a job process that leads a session or group takes all of it along.
 * Only processes that carry one of these marks of the job, or descend from one, are signalled. The Studio itself,
 * its parents, other jobs, other Studio servers and the local model server never carry the mark.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";

interface Stat { state: string; ppid: number; pgid: number; sid: number; start: string }
const stat = (pid: number): Stat | null => {
  try { const s = readFileSync(`/proc/${pid}/stat`, "utf8"); const f = s.slice(s.lastIndexOf(")") + 2).split(" "); return { state: f[0], ppid: Number(f[1]), pgid: Number(f[2]), sid: Number(f[3]), start: f[19] ?? "" }; } catch { return null; }
};
export interface Pid { pid: number; start: string }
export const startTime = (pid: number) => stat(pid)?.start || null;
export const sameProcess = (p: Pid) => { const s = stat(p.pid); return !!s && s.state !== "Z" && s.start === p.start; };

const all = () => { const m = new Map<number, Stat>(); for (const n of readdirSync("/proc")) { if (!/^\d+$/.test(n)) continue; const s = stat(Number(n)); if (s && s.state !== "Z") m.set(Number(n), s); } return m; };
export function descendants(pid: number): number[] {
  const kids = new Map<number, number[]>();
  for (const [p, st] of all()) { const l = kids.get(st.ppid); if (l) l.push(p); else kids.set(st.ppid, [p]); }
  const out: number[] = [], walk = (p: number) => { for (const k of kids.get(p) ?? []) { out.push(k); walk(k); } };
  walk(pid); return out;
}
const ancestry = () => { const s = new Set<number>(); for (let p: number | undefined = process.pid, i = 0; p && i < 64; p = stat(p)?.ppid, i++) s.add(p); return s; };
const signal = (pid: number, sig: NodeJS.Signals) => { try { process.kill(pid, sig); } catch { /* already gone */ } };

/**
 * The seeds, everything below them, and every process in a session or process group that one of them leads.
 * The kernel does not give a pid to a new process while a session or group still uses it, so a session id is safe to match.
 * `leaders` collects the leaders seen, so their sessions are still found after the leader itself has ended.
 */
export function closure(seeds: Iterable<number>, leaders = new Set<number>(), procs = all()): Map<number, Pid> {
  const kids = new Map<number, number[]>(), bySid = new Map<number, number[]>(), add = (m: Map<number, number[]>, k: number, v: number) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
  for (const [p, st] of procs) { add(kids, st.ppid, p); add(bySid, st.sid, p); if (st.pgid !== st.sid) add(bySid, st.pgid, p); }
  const mine = ancestry(), out = new Map<number, Pid>(), todo = [...seeds];
  for (const l of leaders) todo.push(...(bySid.get(l) ?? []));
  while (todo.length) {
    const p = todo.pop()!, st = procs.get(p); if (!st || p <= 1 || mine.has(p) || out.has(p)) continue;
    out.set(p, { pid: p, start: st.start }); todo.push(...(kids.get(p) ?? []));
    if (st.sid === p || st.pgid === p) { leaders.add(p); todo.push(...(bySid.get(p) ?? [])); }
  }
  return out;
}

// ---- one group per job
export const MARK = "STUDIO_JOB_GROUP";
interface Group { token: string; roots: Map<string, Pid>; leaders: Set<number>; cg: string | null | undefined; floor: number; live: number }
const groups = new Map<string, Group>(), byRoot = new Map<string, Group>(), key = (p: Pid) => `${p.pid}:${p.start}`;
const CG = "/sys/fs/cgroup";
let cgBase: string | null | undefined; // the Studio's own cgroup folder, if job cgroups can be made in it
/** Can a child move itself into a new cgroup below ours? Tested once with a real move. */
export function cgroupBase(): string | null {
  if (cgBase !== undefined) return cgBase; cgBase = null;
  if (process.env.STUDIO_NO_CGROUP === "1") return null; // to test the fallback
  try {
    const line = readFileSync("/proc/self/cgroup", "utf8").split("\n").find((l) => l.startsWith("0::")); if (!line) return null;
    const base = `${CG}${line.slice(3).trim()}`, probe = `${base}/studio-probe-${process.pid}`; if (!existsSync(`${base}/cgroup.procs`)) return null;
    for (const d of readdirSync(base)) if (/^studio-(job|probe)-/.test(d)) try { rmdirSync(`${base}/${d}`); } catch { /* still in use */ } // empty ones left by a crash
    mkdirSync(probe); const r = Bun.spawnSync(["/bin/sh", "-c", 'echo 0 > "$0"', `${probe}/cgroup.procs`], { stdout: "ignore", stderr: "ignore" }); for (let i = 0; i < 20; i++) { try { rmdirSync(probe); break; } catch { Bun.sleepSync(5); } }
    if (r.exitCode === 0) cgBase = base;
  } catch { /* no cgroup v2, or not ours: the other marks still work */ }
  return cgBase;
}
const safe = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80);
function groupNamed(token: string, floor = Infinity): Group {
  const g: Group = groups.get(token) ?? { token, roots: new Map(), leaders: new Set(), cg: undefined, floor, live: 0 }; groups.set(token, g); return g;
}
const newGroup = (name?: string) => groupNamed(name ? `job-${safe(name)}` : `run-${process.pid}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
const cgOf = (g: Group) => { if (g.cg === undefined) { const b = cgroupBase(); g.cg = null; if (b) try { const d = `${b}/studio-${g.token}`; mkdirSync(d, { recursive: true }); g.cg = d; } catch { /* fall back */ } } return g.cg; };
const markOf = (pid: number) => { try { return readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").find((v) => v.startsWith(`${MARK}=`))?.slice(MARK.length + 1) ?? null; } catch { return null; } };
const cgProcs = (dir: string): number[] => { try { return [...readFileSync(`${dir}/cgroup.procs`, "utf8").split("\n").filter(Boolean).map(Number), ...readdirSync(dir).filter((d) => statSync(`${dir}/${d}`).isDirectory()).flatMap((d) => cgProcs(`${dir}/${d}`))]; } catch { return []; } };
/** The group of a process: from this server's records, else from its mark (after a restart of the Studio). */
function groupOf(p: Pid): Group | null {
  const g = byRoot.get(key(p)); if (g) return g; if (!sameProcess(p)) return null;
  const t = markOf(p.pid); if (!t) return null; const found = groupNamed(t, Number(p.start)); found.floor = Math.min(found.floor, Number(p.start));
  try { const c = readFileSync(`/proc/${p.pid}/cgroup`, "utf8").match(/^0::(.*\/studio-[^/\n]+)$/m); if (c && !found.cg) found.cg = `${CG}${c[1]}`; } catch { /* gone */ }
  return found;
}
/** Every live process of a group. */
function members(g: Group, procs = all()): Map<number, Pid> {
  const seeds: number[] = [];
  for (const r of g.roots.values()) if (sameProcess(r)) seeds.push(r.pid);
  if (g.cg) seeds.push(...cgProcs(g.cg));
  for (const [p, st] of procs) if (Number(st.start) >= g.floor && markOf(p) === g.token) seeds.push(p); // older processes cannot be of this job
  return closure(seeds, g.leaders, procs);
}

/** SIGTERM the listed processes, all their descendants and every other process of their jobs, then SIGKILL what is left after the grace. Returns how many were still alive at the end (0 = clean). */
export async function killTrees(roots: Pid[], graceMs = 2000): Promise<{ stopped: number; alive: number }> {
  const gs = new Set<Group>(), leaders = new Set<number>(), tree = new Map<number, Pid>();
  for (const r of roots) { const g = groupOf(r); if (g) gs.add(g); }
  const collect = () => { // again on each pass: a process can fork while it is being stopped
    const procs = all(), found = closure(roots.filter((r) => r.pid > 1 && sameProcess(r)).map((r) => r.pid), leaders, procs);
    for (const g of gs) for (const [p, x] of members(g, procs)) found.set(p, x);
    for (const [pid, p] of found) if (!tree.has(pid)) { tree.set(pid, p); signal(pid, "SIGTERM"); }
  };
  const left = () => [...tree.values()].filter(sameProcess);
  collect();
  for (const end = Date.now() + graceMs; Date.now() < end && left().length; ) { await Bun.sleep(50); collect(); }
  for (let i = 0; i < 40 && left().length; i++) {
    for (const g of gs) if (g.cg) try { writeFileSync(`${g.cg}/cgroup.kill`, "1"); } catch { /* older kernel: the signals below do it */ }
    for (const p of left()) signal(p.pid, "SIGKILL"); await Bun.sleep(50); collect();
  }
  for (const g of gs) if (!g.live && !members(g).size) endGroup(g);
  return { stopped: tree.size, alive: left().length };
}
/** Stop every process of a job by its name (the one given to trackSpawns), also after a restart of the Studio. */
export async function killJob(name: string, graceMs = 2000) {
  const g = groupNamed(`job-${safe(name)}`, 0); g.floor = Math.min(g.floor, g.roots.size ? g.floor : 0); cgOf(g);
  const first = [...members(g).values()]; for (const r of first) byRoot.set(key(r), g);
  if (!first.length) { if (!g.live) endGroup(g); return { stopped: 0, alive: 0 }; } return killTrees(first, graceMs);
}
function endGroup(g: Group) {
  if (g.cg) for (let i = 0; i < 20; i++) { try { rmdirSync(g.cg); break; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EBUSY") break; Bun.sleepSync(5); } }
  for (const r of g.roots.values()) byRoot.delete(key(r)); groups.delete(g.token);
}

// Every process started inside `trackSpawns(fn)` is reported, also from async code far down in the engine or the runner.
// Bun's node:child_process goes through Bun.spawn, so one wrapper sees both. Each one gets the job's marks before it runs.
const owner = new AsyncLocalStorage<{ onPid: (p: Pid) => void; g: Group } | null>();
let wrapped = false;
const SHIM = 'echo 0 > "$0" 2>/dev/null; exec "$@"'; // join the job's cgroup, then become the real program (same pid)
function marked(g: Group, a: any[]): any[] {
  const obj = !Array.isArray(a[0]), o = { ...(obj ? a[0] : a[1] ?? {}) }, cmd: string[] = obj ? o.cmd : a[0];
  if (!Array.isArray(cmd) || !cmd.length) return a;
  const env = { ...(o.env ?? process.env), [MARK]: g.token }, cg = cgOf(g);
  // A program that does not exist must fail the same way as before, so the shim is used only for one that does
  const full = cg && Bun.which(cmd[0], { PATH: env.PATH ?? "", cwd: o.cwd }) ? ["/bin/sh", "-c", SHIM, `${cg}/cgroup.procs`, ...cmd] : cmd;
  return obj ? [{ ...o, cmd: full, env }, ...a.slice(1)] : [full, { ...o, env }, ...a.slice(2)];
}
/** `name` (the job id) lets killJob find the processes after a restart. When `fn` ends, whatever it started and left running is stopped. */
export async function trackSpawns<T>(onPid: (p: Pid) => void, fn: () => Promise<T>, name?: string): Promise<T> {
  if (!wrapped) {
    wrapped = true; const real = Bun.spawn as any;
    (Bun as any).spawn = function (...a: any[]) {
      const hook = owner.getStore(); if (!hook) return real.apply(Bun, a);
      const p = real.apply(Bun, marked(hook.g, a)), start = startTime(p.pid);
      if (start) { const r = { pid: p.pid, start }; hook.g.roots.set(key(r), r); hook.g.floor = Math.min(hook.g.floor, Number(start)); byRoot.set(key(r), hook.g); hook.onPid(r); }
      return p;
    };
  }
  const g = newGroup(name); g.live++;
  try { return await owner.run({ onPid, g }, fn); }
  finally { g.live--; if (!g.live) { if (members(g).size) await killTrees([...g.roots.values()]); endGroup(g); } }
}
export const untracked = <T>(fn: () => T): T => owner.run(null, fn);
