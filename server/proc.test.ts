// Stop must end every process of a job, also the ones that left the process tree, and nothing else.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { cgroupBase, killJob, killTrees, sameProcess, startTime, trackSpawns, type Pid } from "./proc.ts";

const ROOT = process.env.STUDIO_TEST_TMP ?? "/tmp", made: string[] = [], others: Pid[] = [];
const tmp = () => { mkdirSync(ROOT, { recursive: true }); const d = mkdtempSync(join(ROOT, "proc-")); made.push(d); return d; };
afterAll(async () => { for (const p of others) if (sameProcess(p)) process.kill(p.pid, "SIGKILL"); for (const d of made) rmSync(d, { recursive: true, force: true }); });
const pidOf = (pid: number): Pid => ({ pid, start: startTime(pid)! });
const lines = (f: string) => existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map(Number) : [];
async function until(f: string, n: number) { for (let i = 0; i < 200 && lines(f).length < n; i++) await Bun.sleep(25); expect(lines(f).length).toBe(n); return lines(f).map(pidOf); }
const lockFree = (lock: string) => Bun.spawnSync(["flock", "-n", lock, "true"]).exitCode === 0;
/** Processes that leave the tree: a new session, a double fork in the same group, one that holds a GPU lock, and (with cgroups) one with no environment at all. */
const escapes = (out: string, lock: string) => [
  `(setsid sh -c 'echo $$ >> ${out}; exec sleep 300' &)`, `(sh -c 'echo $$ >> ${out}; exec sleep 300' &)`,
  `(setsid flock -n ${lock} sh -c 'echo $$ >> ${out}; exec sleep 300' &)`, ...(cgroupBase() ? [`(env -i /usr/bin/setsid /bin/sh -c 'echo $$ >> ${out}; exec /bin/sleep 300' &)`] : []),
];
function bystanders() { // not of the job: must live on
  const a = Bun.spawn(["setsid", "sleep", "300"]), b = Bun.spawn(["sleep", "300"], { env: { ...process.env, STUDIO_JOB_GROUP: "job-someone-else" } });
  const p = [a.pid, b.pid].map(pidOf); others.push(...p); return p;
}

test("Stop ends children that were reparented, in a new session or still in the group, and frees the GPU lock", async () => {
  const d = tmp(), out = join(d, "pids"), lock = join(d, "gpu.lock"), es = escapes(out, lock), keep = bystanders(), roots: Pid[] = []; let free!: () => void;
  const job = trackSpawns((p) => roots.push(p), async () => { Bun.spawn(["bash", "-c", `${es.join("; ")}; exec sleep 300`], { detached: true } as any); await new Promise<void>((ok) => { free = ok; }); });
  const kids = await until(out, es.length); expect(lockFree(lock)).toBe(false);
  const r = await killTrees(roots.filter(sameProcess)); // what jobs.ts does on Stop while the job still runs
  expect(r.alive).toBe(0); expect(kids.filter(sameProcess)).toEqual([]); expect(roots.filter(sameProcess)).toEqual([]); expect(lockFree(lock)).toBe(true);
  expect(keep.every(sameProcess)).toBe(true); free(); await job;
}, 20_000);

test("when a job ends, what it left running is stopped, also when its first process is gone already", async () => {
  const d = tmp(), out = join(d, "pids"), es = escapes(out, join(d, "l")), keep = bystanders();
  await trackSpawns(() => {}, async () => { await Bun.spawn(["bash", "-c", es.join("; ")]).exited; await until(out, es.length); });
  const kids = lines(out).map((pid) => ({ pid, start: startTime(pid) ?? "gone" })); expect(kids.filter(sameProcess)).toEqual([]); expect(keep.every(sameProcess)).toBe(true);
}, 20_000);

test("killJob finds a job's processes by their mark alone, as after a restart of the Studio", async () => {
  const mine = Bun.spawn(["setsid", "sleep", "300"], { env: { ...process.env, STUDIO_JOB_GROUP: "job-j-42" } }), keep = bystanders(), p = pidOf(mine.pid); others.push(p);
  const r = await killJob("j-42"); expect(r.alive).toBe(0); expect(sameProcess(p)).toBe(false); expect(keep.every(sameProcess)).toBe(true);
}, 20_000);
