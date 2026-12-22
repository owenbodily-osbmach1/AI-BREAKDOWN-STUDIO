/** Stop through jobs.ts: processes that left the job's tree (setsid, a double fork, a cleared environment) end too; another job's processes stay. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { Job } from "../shared/types.ts";
import * as kit from "./testkit.ts";
import { cgroupBase } from "./proc.ts";

const dir = kit.makeData(); process.env.STUDIO_DATA = dir;
const { startServer } = await import("./server.ts");
let s: Awaited<ReturnType<typeof startServer>>, base = "", token = "";
const call = async <T = any>(m: string, p: string, body?: unknown): Promise<T> => { const r = await fetch(base + p, { method: m, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }), t = await r.text(); if (r.status !== 200) throw new Error(`${r.status} ${t}`); return JSON.parse(t); };
// each video gets its own sleep lengths, so a process can be told apart by its command line
const seed = 7000 + Math.floor(Math.random() * 900), secs: Record<string, number[]> = { vid: [seed, seed + 1, seed + 2], other: [seed + 10, seed + 11, seed + 12] };
const find = (n: number) => fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => { try { return fs.readFileSync(`/proc/${p}/cmdline`, "utf8").split("\0").join(" ").trim().replace(/^\/bin\//, "") === `sleep ${n}` && !fs.readFileSync(`/proc/${p}/stat`, "utf8").split(") ")[1].startsWith("Z"); } catch { return false; } });
const escapers = (v: string) => { const [a, b, c] = secs[v]; return `setsid -f sleep ${a} </dev/null >/dev/null 2>&1; (sleep ${b} </dev/null >/dev/null 2>&1 &); env -i /usr/bin/setsid -f /bin/sleep ${c} </dev/null >/dev/null 2>&1; trap '' TERM; sleep 987`; };
const engine = { ...kit.engine, applyOverrides: async (id: string, b: string, _o: unknown, on: (s: string) => void) => { on("Draw"); const p = Bun.spawn(["bash", "-c", escapers(id)], { stdout: "ignore", stderr: "ignore" }); await p.exited; return kit.engine.buildFrom!("", id, b, () => {}); } };

beforeAll(async () => { const dist = path.join(dir, "dist"); fs.mkdirSync(dist, { recursive: true }); fs.writeFileSync(path.join(dist, "index.html"), "<title>app</title>"); s = await startServer({ port: 0, dist, modules: { engine: engine as any, runner: kit.runner }, buildMedia: false }); base = `http://127.0.0.1:${s.port}`; token = fs.readFileSync(path.join(dir, "token"), "utf8").trim(); });
afterAll(async () => { await s.stop(); for (const n of [...secs.vid, ...secs.other]) for (const p of find(n)) try { process.kill(Number(p), "SIGKILL"); } catch { /* gone */ } fs.rmSync(dir, { recursive: true, force: true }); });

test("Stop ends the processes that escaped the job's tree, and leaves another job's processes alone", async () => {
  const a = await call<Job>("POST", "/api/videos/vid/edit", { overrides: { graphics: { "gfx:a": { text: "A" } } } }), b = await call<Job>("POST", "/api/videos/other/edit", { overrides: { graphics: { "gfx:a": { text: "B" } } } });
  for (let i = 0; i < 200 && [...secs.vid, ...secs.other].some((n) => !find(n).length); i++) await Bun.sleep(25);
  const mine = secs.vid.map(find), theirs = secs.other.map(find);
  expect(mine.map((x) => x.length)).toEqual([1, 1, 1]); expect(theirs.map((x) => x.length)).toEqual([1, 1, 1]);
  // they really left: none of them is a child of the server's process tree any more
  for (const p of [...mine.flat(), ...theirs.flat()]) expect(Number(fs.readFileSync(`/proc/${p}/stat`, "utf8").split(") ")[1].split(" ")[1])).not.toBe(process.pid);
  expect((await call<Job>("POST", `/api/jobs/${a.id}/stop`)).state).toBe("cancelled");
  // without a job cgroup, a child with a cleared environment in a new session cannot be told apart (the fallback marks are the environment and the session)
  expect(secs.vid.map(find).slice(0, cgroupBase() ? 3 : 2)).toEqual(cgroupBase() ? [[], [], []] : [[], []]);
  expect(secs.other.map(find)).toEqual(theirs);
  expect(["working", "rendering"]).toContain((await call<Job>("GET", `/api/jobs/${b.id}`)).state);
  expect((await call<Job>("POST", `/api/jobs/${b.id}/stop`)).state).toBe("cancelled");
  expect(secs.other.map(find).slice(0, cgroupBase() ? 3 : 2)).toEqual(cgroupBase() ? [[], [], []] : [[], []]);
}, 30_000);
