import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { Job, Note } from "../shared/types.ts";
import * as kit from "./testkit.ts";
import { descendants, sameProcess, startTime } from "./proc.ts";
import { workerPid } from "./dictate.ts";

const dir = kit.makeData(); process.env.STUDIO_DATA = dir;
const { startServer } = await import("./server.ts"); const db = await import("./db.ts"); const { inject } = await import("./modules.ts");
let s: Awaited<ReturnType<typeof startServer>>, base = "", token = "";
const H = () => ({ authorization: `Bearer ${token}` });
const get = (p: string, h: Record<string, string> = {}) => fetch(base + p, { headers: { ...H(), ...h }, redirect: "manual" });
const call = (m: string, p: string, body?: unknown, h: Record<string, string> = {}) => fetch(base + p, { method: m, headers: { ...H(), ...h }, body: body === undefined ? undefined : JSON.stringify(body) });
const ok = async <T = any>(r: Promise<Response>): Promise<T> => { const x = await r, t = await x.text(); if (x.status !== 200) throw new Error(`${x.status} ${t}`); return JSON.parse(t); };
const until = async (id: string, ...states: string[]): Promise<Job> => { for (let i = 0; i < 400; i++) { const j = await ok<Job>(get(`/api/jobs/${id}`)); if (states.includes(j.state)) return j; await Bun.sleep(25); } throw new Error(`job ${id} is ${(await ok<Job>(get(`/api/jobs/${id}`))).state}: ${JSON.stringify(db.getJob(id))}`); };
const note = (b: object = {}, v = "vid") => ok<Note>(call("POST", `/api/videos/${v}/notes`, { frame: 40, f0: 30, f1: 60, targets: ["gfx:a"], text: "Make it bigger", ...b }));
const edit = (v = "vid", b: object = {}) => ok<Job>(call("POST", `/api/videos/${v}/edit`, { overrides: { graphics: { "gfx:a": { text: "Hi" } } }, ...b }));

beforeAll(async () => { const dist = path.join(dir, "dist"); fs.mkdirSync(path.join(dist, "assets"), { recursive: true }); fs.writeFileSync(path.join(dist, "index.html"), "<title>app</title>"); fs.writeFileSync(path.join(dist, "assets/a-12345678.js"), "1"); s = await startServer({ port: 0, dist, modules: { engine: kit.engine, runner: kit.runner } }); base = `http://127.0.0.1:${s.port}`; token = fs.readFileSync(path.join(dir, "token"), "utf8").trim(); });
beforeEach(() => Object.assign(kit.fake, { hang: false, shift: 0, delay: 0, boom: "", maxPerVideo: 0 }));
afterAll(async () => { await s.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

test("login: the token file is private, the cookie works, a wrong token does not", async () => {
  expect(fs.statSync(path.join(dir, "token")).mode & 0o777).toBe(0o600);
  expect((await fetch(`${base}/login?token=wrong`, { redirect: "manual" })).status).toBe(401);
  const r = await fetch(`${base}/login?token=${token}`, { redirect: "manual", headers: { "x-forwarded-proto": "https" } }), c = r.headers.get("set-cookie")!;
  expect(r.status).toBe(200); expect(r.headers.get("location")).toBeNull(); expect(r.headers.get("cache-control")).toContain("no-store"); expect(await r.clone().text()).not.toContain(token); expect(c).toContain("HttpOnly"); expect(c).toContain("SameSite=Strict"); expect(c).toContain("Secure"); expect(c).not.toContain(token);
  expect((await fetch(`${base}/api/videos`, { headers: { cookie: c.split(";")[0] } })).status).toBe(200); expect((await fetch(`${base}/api/videos`, { headers: { cookie: "studio_session=x" } })).status).toBe(401);
});
test("401 without login on every class of route", async () => {
  const n = await note();
  for (const p of ["/", "/index.html", "/assets/a-12345678.js", "/api/videos", "/api/videos/vid", "/api/videos/vid/media/v2/final.mp4", "/api/videos/vid/media/v2/poster.jpg", `/api/videos/vid/file?path=${dir}/src/plan.ts`, "/api/steps/s1", "/api/videos/vid/notes", "/api/videos/vid/notes.md", `/api/notes/${n.id}/frame.jpg`, "/api/videos/vid/locks", "/api/jobs", "/api/jobs/x/stills/0.jpg", "/api/rules", "/api/models", "/api/scores", "/api/experiments/x", "/api/stream", "/api/nothing"]) expect([p, (await fetch(base + p)).status]).toEqual([p, 401]);
  for (const [m, p] of [["POST", "/api/videos/vid/notes"], ["PATCH", `/api/notes/${n.id}`], ["DELETE", `/api/notes/${n.id}`], ["POST", "/api/dictate"], ["POST", "/api/videos/vid/edit"], ["POST", "/api/videos/vid/send"], ["POST", "/api/jobs/x/stop"], ["POST", "/api/videos/vid/current"], ["DELETE", "/api/rules/x"]]) expect([p, (await fetch(base + p, { method: m, body: "{}" })).status]).toEqual([p, 401]);
});
test("a write needs the same origin, also behind a proxy", async () => {
  const w = async (h: Record<string, string>) => (await call("POST", "/api/rules", { text: "Keep captions short" }, h)).status, t = "studio.example.org";
  expect(await w({})).toBe(200); expect(await w({ origin: base })).toBe(200); expect(await w({ origin: `https://${t}`, host: t })).toBe(200); expect(await w({ origin: `https://${t}`, "x-forwarded-host": t })).toBe(200);
  for (const o of ["https://evil.example", "null", `https://${t}`, "http://127.0.0.1:1"]) expect([o, await w({ origin: o })]).toEqual([o, 403]);
  expect(await w({ origin: "https://evil.example", "x-forwarded-host": t })).toBe(403); expect(await w({ "sec-fetch-site": "cross-site" })).toBe(403);
});
test("the server listens on loopback only", () => expect(s.server.hostname).toBe("127.0.0.1"));
test("files: only paths in the manifest; links out of the project and traversal are refused", async () => {
  const f = (p: string) => get(`/api/videos/vid/file?path=${encodeURIComponent(p)}&line=2`), src = path.join(dir, "src");
  const good = await ok(f(`${src}/plan.ts`)); expect(good).toEqual({ path: `${src}/plan.ts`, text: "// plan\nconst size = 84;\nexport { size };\n", line: 2 }); expect((await f(`${src}/../src/plan.ts`)).status).toBe(200);
  for (const p of ["/etc/passwd", "/etc/hostname", `${src}/evil.ts`, `${src}/notlisted.ts`, `${src}/../token`, `${dir}/token`, `${dir}/studio.db`, "../../../../etc/passwd", `${src}/plan.ts\0.jpg`, "."]) expect([p, (await f(p)).status]).toEqual([p, 404]);
  expect((await get("/api/videos/vid/file")).status).toBe(400); const wav = await f(`${src}/01.wav`); expect(wav.headers.get("content-type")).toBe("audio/wav");
  for (const p of ["/api/videos/vid/media/v2/meta.json", "/api/videos/vid/media/v2/..%2f..%2f..%2ftoken", "/api/videos/vid/media/..%2f..%2fsrc/final.mp4", "/api/videos/..%2ftoken", "/api/steps/..%2f..%2ftoken", "/%2e%2e%2ftoken", "/..%2f..%2ftoken.txt", "/assets/..%2f..%2ftoken.txt"]) { const r = await get(p); expect([p, r.status >= 400 || (await r.text()).includes("<title>app")]).toEqual([p, true]); }
});
test("media: ranges, 416, 304, proxy matches the final", async () => {
  const p = "/api/videos/vid/media/v2/final.mp4", whole = new Uint8Array(await (await get(p)).arrayBuffer()), size = whole.length; expect(size).toBe(fs.statSync(path.join(dir, "src/final.mp4")).size);
  const r = await get(p, { range: "bytes=100-199" }); expect(r.status).toBe(206); expect(r.headers.get("content-range")).toBe(`bytes 100-199/${size}`); expect(new Uint8Array(await r.arrayBuffer())).toEqual(whole.slice(100, 200));
  const t = await get(p, { range: "bytes=-50" }); expect(t.status).toBe(206); expect(new Uint8Array(await t.arrayBuffer())).toEqual(whole.slice(-50)); expect((await get(p, { range: `bytes=${size - 10}-` })).headers.get("content-length")).toBe("10"); expect((await get(p, { range: `bytes=${size}-` })).status).toBe(416);
  expect((await get(p, { "if-none-match": r.headers.get("etag")! })).status).toBe(304);
  const px = await get("/api/videos/vid/media/v2/proxy.mp4"); expect(px.status).toBe(200); await px.arrayBuffer();
  const j = JSON.parse(Bun.spawnSync(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=width,has_b_frames:packet=flags", "-of", "json", path.join(dir, "media/vid/v2/proxy.mp4")]).stdout.toString()); expect(j.streams[0]).toMatchObject({ width: 540, has_b_frames: 0 });
  expect(j.packets.length).toBe(kit.FRAMES); expect(j.packets.map((k: any, i: number) => (k.flags.startsWith("K") ? i : -1)).filter((i: number) => i >= 0)).toEqual(Array.from({ length: kit.FRAMES / 15 }, (_, i) => i * 15));
  const pk = await ok(get("/api/videos/vid/media/v2/peaks.json")); expect(pk.rate).toBe(100); expect(Math.abs(pk.peaks.length - 500)).toBeLessThan(15); expect(Math.max(...pk.peaks)).toBeGreaterThan(0.05);
});
test("note frames are the true frames of the final, with the box drawn", async () => {
  for (const f of [0, 1, 2, 29, 30, 31, 63, 74, 99, 127, 148, 149]) { const n = await note({ frame: f, f0: f, f1: f + 1, targets: [] }), r = await get(`/api/notes/${n.id}/frame.jpg`); expect(r.headers.get("content-type")).toBe("image/jpeg"); const out = path.join(dir, "t.jpg"); await Bun.write(out, await r.arrayBuffer()); expect([f, kit.readNumber(out)]).toEqual([f, f]); await call("DELETE", `/api/notes/${n.id}`); }
  const n = await note({ frame: 0, box: { x: 100, y: 200, w: 300, h: 9999 } }); expect(n.box).toEqual({ x: 100, y: 200, w: 300, h: kit.H - 200 }); await Bun.write(path.join(dir, "b.jpg"), await (await get(`/api/notes/${n.id}/frame.jpg`)).arrayBuffer());
  const px = Bun.spawnSync(["ffmpeg", "-v", "error", "-i", path.join(dir, "b.jpg"), "-vf", "crop=2:2:104:500,format=rgb24", "-f", "rawvideo", "-"]).stdout; expect(px[0]).toBeGreaterThan(180); expect(px[1]).toBeGreaterThan(180); expect(px[2]).toBeLessThan(90);
});
test("notes: create, change, reply, idea, delete, bad input", async () => {
  const n = await note({ text: "Too wide #Text", clientId: "c1" }); expect(n).toMatchObject({ status: "draft", tags: ["text"], version: "v2", videoId: "vid", f0: 30, f1: 60, frame: 40 }); expect((await note({ text: "Too wide #Text", clientId: "c1" })).id).toBe(n.id);
  const idea = await note({ text: "Do one about cats #idea" }); expect(idea.status).toBe("parked");
  expect(await ok(call("PATCH", `/api/notes/${n.id}`, { text: "Now an #idea" }))).toMatchObject({ tags: ["idea"], status: "parked" }); expect(await ok(call("PATCH", `/api/notes/${n.id}`, { text: "Narrower", box: { x: 1, y: 2, w: 3, h: 4 } }))).toMatchObject({ tags: [], status: "draft", box: { x: 1, y: 2, w: 3, h: 4 } }); expect((await ok(call("PATCH", `/api/notes/${n.id}`, { box: null }))).box).toBeUndefined();
  await ok(call("PATCH", `/api/notes/${n.id}`, { status: "closed" })); expect(await ok(call("POST", `/api/notes/${n.id}/replies`, { text: "Still wrong" }))).toMatchObject({ status: "draft", replies: [{ by: "owner", text: "Still wrong" }] });
  for (const b of [{ text: "", targets: [] }, { frame: 999 }, { f0: -1 }, { verdict: "maybe" }, { targets: "x" }, { version: "v99" }]) expect((await call("POST", "/api/videos/vid/notes", { frame: 1, text: "x", ...b })).status).toBeGreaterThanOrEqual(400);
  expect((await call("PATCH", `/api/notes/${n.id}`, { videoId: "other" })).status).toBe(400); expect((await fetch(`${base}/api/videos/vid/notes`, { method: "POST", headers: H(), body: "{" })).status).toBe(400);
  await ok(call("DELETE", `/api/notes/${n.id}`)); expect((await call("PATCH", `/api/notes/${n.id}`, { text: "x" })).status).toBe(404); expect((await ok<Note[]>(get("/api/videos/vid/notes"))).some((x) => x.id === n.id)).toBe(false);
});
test("notes.md alone is enough to act on a note", async () => {
  const n = await note({ text: "Make it bigger", box: { x: 10, y: 20, w: 30, h: 40 } }); await ok(call("POST", `/api/notes/${n.id}/replies`, { text: "About 20 percent" })); const md = await (await get(`/api/videos/vid/notes.md?ids=${n.id}`)).text();
  for (const t of ["0:01.33, frame 40", "`gfx:a` Label of gfx:a", `code: ${dir}/src/plan.ts:2-3`, `font = Inter Bold  [${dir}/src/plan.ts:2]`, "seed = not recorded", "> Make it bigger", "About 20 percent", "x 10, y 20, width 30, height 40"]) expect(md).toContain(t);
  expect(fs.existsSync(md.match(/frame image: (\S+\.jpg)/)![1])).toBe(true); expect((await get("/api/videos/vid/notes.md?ids=nope")).status).toBe(400);
});
test("edit: ready → accept moves the pointer, open notes follow their part, undo moves back", async () => {
  const n = await note(), j = await until((await edit()).id, "ready"); expect(j.steps.map((x) => [x.name, x.state])).toEqual([["Check what changes", "done"], ["Compose", "done"], ["Mix", "done"]]); expect(j.result).toBeTruthy(); expect((await ok(get("/api/videos/vid"))).versions.find((v: any) => v.current).id).toBe("v2");
  expect((await call("POST", `/api/jobs/${j.id}/decide`, { changeId: "zz", accept: true })).status).toBe(404); expect((await ok(call("POST", `/api/jobs/${j.id}/decide`, { all: true, accept: true }))).state).toBe("accepted");
  const m = await ok(get("/api/videos/vid")); expect(m.versions.find((v: any) => v.current)).toMatchObject({ id: j.result, parent: "v2", jobId: j.id }); expect(m.components[0].f0).toBe(40); expect(db.getNote(n.id)).toMatchObject({ version: j.result, f0: 40, f1: 70, frame: 50 });
  expect((await ok(get("/api/videos/vid?version=v2"))).components[0].f0).toBe(30); await ok(call("POST", "/api/videos/vid/current", { version: "v2" })); expect(db.getNote(n.id)).toMatchObject({ version: "v2", f0: 30, f1: 60, frame: 40 }); expect((await call("POST", "/api/videos/vid/current", { version: "nope" })).status).toBe(404);
});
test("edit: a lock or a new length waits for the owner, then continues", async () => {
  const locks = await ok(call("POST", "/api/videos/vid/locks", { kind: "picture", f0: 50, f1: 70 })); expect((await ok(call("POST", "/api/videos/vid/impact", { overrides: { music: { gain: 0.5 } } }))).locksHit).toEqual([locks[0].id]);
  kit.fake.shift = 6; const j = await until((await edit()).id, "needs_owner"); expect(j.question).toContain("1 locked range"); expect(j.question).toContain("6 frames longer"); expect((await call("POST", `/api/jobs/${j.id}/decide`, { all: true, accept: true })).status).toBe(409);
  const k = await until((await edit("vid", { confirm: true })).id, "ready"); expect(k.changes[0].lockHit).toBe(true); // a waiting job does not block the video
  await ok(call("POST", `/api/jobs/${j.id}/continue`)); expect((await until(j.id, "ready")).result).toBeTruthy(); expect(await ok(call("DELETE", `/api/locks/${locks[0].id}`))).toEqual([]);
  for (const o of [null, {}, { nope: 1 }, { music: { file: "/etc/passwd" } }, JSON.parse('{"graphics":{"__proto__":{"a":1}}}')]) expect((await call("POST", "/api/videos/vid/edit", { overrides: o })).status).toBe(400);
});
test("one job at a time per video, two videos side by side; takes appear in the script", async () => {
  kit.fake.delay = 150; const t0 = Date.now(), js = await Promise.all([edit(), edit(), edit("other"), edit("other")]); for (const j of js) await until(j.id, "ready"); expect(kit.fake.maxPerVideo).toBe(1); const at = js.map((j) => db.getJob(j.id)); expect(at[2].steps[1].name).toBe("Compose"); expect(Date.now() - t0).toBeLessThan(2000);
  kit.fake.delay = 0; const t = await ok<Job>(call("POST", "/api/videos/vid/takes", { line: 1, n: 2 })); await until(t.id, "ready"); expect((await ok(get("/api/videos/vid"))).script[0].takes.map((x: any) => x.id)).toEqual(["t1-0", "t1-1"]); expect((await call("POST", "/api/videos/vid/takes", { line: 9, n: 2 })).status).toBe(400);
});
test("stop ends the whole process tree, and the job can be tried again", async () => {
  kit.fake.hang = true; const j = await edit(); await until(j.id, "rendering"); while (!db.jobPids(j.id).length) await Bun.sleep(10); const root = db.jobPids(j.id)[0]; await Bun.sleep(150);
  const tree = [root.pid, ...descendants(root.pid)].map((pid) => ({ pid, start: startTime(pid)! })); expect(tree.length).toBe(3); const t0 = Date.now(); expect((await ok(call("POST", `/api/jobs/${j.id}/stop`))).state).toBe("cancelled"); expect(tree.filter(sameProcess)).toEqual([]); expect(Date.now() - t0).toBeLessThan(5000);
  expect((await call("POST", `/api/jobs/${j.id}/stop`)).status).toBe(409); kit.fake.hang = false; await ok(call("POST", `/api/jobs/${j.id}/retry`)); expect((await until(j.id, "ready")).state).toBe("ready");
});
test("a failed job shows the error; retry works; a late answer on an old base is refused", async () => {
  kit.fake.boom = "Blender stopped at frame 12"; const j = await edit(); const f = await until(j.id, "failed"); expect(f.error).toBe("Blender stopped at frame 12"); expect(f.steps.at(-1)!.state).toBe("failed"); expect(f.log.join("\n")).toContain("Blender stopped");
  kit.fake.boom = ""; await ok(call("POST", `/api/jobs/${j.id}/retry`)); await until(j.id, "ready"); const k = await until((await edit()).id, "ready"); await ok(call("POST", `/api/jobs/${k.id}/decide`, { all: true, accept: true }));
  expect((await call("POST", `/api/jobs/${j.id}/decide`, { all: true, accept: true })).status).toBe(409); await ok(call("POST", `/api/jobs/${j.id}/retry`)); expect((await until(j.id, "ready")).base).toBe(k.result!); await ok(call("POST", `/api/jobs/${j.id}/decide`, { all: true, accept: false, reason: "no" })); await ok(call("POST", "/api/videos/vid/current", { version: "v2" }));
});
test("send: notes go through the runner, wait for a yes on stills, then each note gets its result", async () => {
  const a = await note({ text: "a picture change" }), b = await note({ text: "second" }); await ok(call("POST", `/api/notes/${a.id}/replies`, { text: "go left" })); const j = await ok<Job>(call("POST", "/api/videos/vid/send", { base: "v2", noteIds: [a.id, b.id] })); expect(j.model).toBe("cloudy"); expect((await call("POST", "/api/videos/vid/send", { noteIds: [a.id] })).status).toBe(409);
  const w = await until(j.id, "needs_owner"); expect(w.stills!.length).toBe(1); expect((await get(`/api/jobs/${j.id}/stills/0.jpg`)).status).toBe(200); expect((await get(`/api/jobs/${j.id}/stills/1.jpg`)).status).toBe(404); expect(w.log.join()).toContain("go left"); expect(db.getNote(a.id).status).toBe("working"); expect((await call("PATCH", `/api/notes/${a.id}`, { text: "x" })).status).toBe(409);
  await ok(call("POST", `/api/jobs/${j.id}/continue`)); const r = await until(j.id, "ready"); expect(db.getNote(a.id)).toMatchObject({ status: "ready", jobId: j.id }); expect(db.getNote(a.id).replies.at(-1)).toMatchObject({ by: "ai", text: "Done" });
  expect((await ok(call("POST", `/api/jobs/${j.id}/decide`, { changeId: r.changes[0].id, accept: true }))).state).toBe("ready"); const mixed = await ok(call("POST", `/api/jobs/${j.id}/decide`, { changeId: r.changes[1].id, accept: false, reason: "too dark" })); expect(mixed).toMatchObject({ state: "ready" }); expect(mixed.question).toContain("cannot build that mix");
  inject({ engine: { ...kit.engine, keepChanges: async (v, job, yes) => { expect(yes.map((c) => c.noteId)).toEqual([a.id]); return kit.engine.buildFrom!("", v, job.base, () => {}); } } }); expect((await ok(call("POST", `/api/jobs/${j.id}/decide`, { changeId: r.changes[1].id, accept: false, reason: "too dark" }))).state).toBe("accepted"); inject({ engine: kit.engine });
  expect([db.getNote(a.id).status, db.getNote(b.id).status]).toEqual(["accepted", "rejected"]); await ok(call("POST", "/api/videos/vid/current", { version: "v2" }));
});
test("a private video never gets a cloud model", async () => {
  const n = await note({}, "secret"), s1 = (model?: string) => call("POST", "/api/videos/secret/send", { noteIds: [n.id], model }); expect((await s1("cloudy")).status).toBe(403); const j = await ok<Job>(s1()); expect(j.model).toBe("boxy"); await until(j.id, "ready"); expect((await call("POST", "/api/videos/secret/experiments", { target: "gfx:a", models: ["boxy", "cloudy"], prompts: ["same"] })).status).toBe(403);
});
test("a private video: voice takes and a re-run refuse the cloud too", async () => {
  const take = (engine?: string) => call("POST", "/api/videos/secret/takes", { line: 1, n: 1, engine }); expect((await take("cloud-voice")).status).toBe(403); expect((await take("not-listed")).status).toBe(400); await until((await ok<Job>(take("box-voice"))).id, "ready");
  expect((await call("POST", "/api/videos/vid/takes", { line: 1, n: 1, engine: "cloud-voice" })).status).toBe(200); // a public video may use it
  const s = db.readStep("s1"); db.recordStep({ ...s, id: "s-secret" }, "secret"); for (const b of [{}, { model: "cloudy" }]) expect((await call("POST", "/api/steps/s-secret/rerun", b)).status).toBe(403);
});
test("dictation runs a program on this computer, without your variables and with model downloads off", async () => {
  const py = path.join(dir, "fake-python"), log = path.join(dir, "dictate.json"), code = `process.env.STUDIO_DATA = ${JSON.stringify(dir)}; process.env.STUDIO_WHISPER_PY = ${JSON.stringify(py)}; process.env.MY_KEY = "x"; const { dictate, stopDictation } = await import(${JSON.stringify(path.join(import.meta.dir, "dictate.ts"))}); console.log(JSON.stringify(await dictate(new Request("http://x", { method: "POST", headers: { "content-type": "audio/wav" }, body: "RIFF" })))); stopDictation();`;
  fs.writeFileSync(py, `#!/bin/sh\nenv > ${log}\necho '{"ready":true}'\nread f\necho '{"text":"hello"}'\n`, { mode: 0o755 }); const r = Bun.spawnSync(["bun", "-e", code]); expect(r.stdout.toString()).toContain("hello"); const e = fs.readFileSync(log, "utf8"); expect(e).toContain("HF_HUB_OFFLINE=1"); expect(e).not.toContain("MY_KEY");
});
test("experiments hide the models until a pick, then count", async () => {
  const e = await ok(call("POST", "/api/videos/vid/experiments", { target: "gfx:a", models: ["cloudy", "boxy"], prompts: ["same"] })); let r = e; while (r.state === "running") { await Bun.sleep(20); r = await ok(get(`/api/experiments/${e.id}`)); }
  expect(r.arms.map((a: any) => [a.id, a.model])).toEqual([["A", "hidden"], ["B", "hidden"]]); expect(r.arms.every((a: any) => a.promptKind === "hidden" && a.stepId === "")).toBe(true); expect(r.info).toBeUndefined(); expect(r.explain).toBeUndefined(); expect(JSON.stringify([r, await ok(get("/api/jobs?video=vid"))].flat().filter((x: any) => x.kind === "experiment" || x.arms))).not.toMatch(/cloudy|boxy/);
  const p = await ok(call("POST", `/api/experiments/${e.id}/pick`, { arm: "A", reason: "clearer" })); expect(p.arms.map((a: any) => a.model).sort()).toEqual(["boxy", "cloudy"]); expect((await call("POST", `/api/experiments/${e.id}/pick`, { arm: "B" })).status).toBe(409);
  const sc = await ok(get("/api/scores")); expect(sc.length).toBe(2); expect(sc[0]).toMatchObject({ role: "code", model: p.arms[0].model, picked: 1, tried: 1 });
});
test("rules, rerun, steps, models, and 501 for a missing section", async () => {
  const list = await ok(call("POST", "/api/rules", { text: "No exclamation marks." })), id = list.at(-1).id; expect((await ok(call("PATCH", `/api/rules/${id}`, { enabled: false }))).at(-1).enabled).toBe(false); expect((await ok(call("DELETE", `/api/rules/${id}`))).some((r: any) => r.id === id)).toBe(false); expect((await call("DELETE", `/api/rules/${id}`)).status).toBe(404);
  expect((await ok(get("/api/steps/s1"))).promptText).toBe("full prompt"); expect((await ok(get("/api/steps/s1"))).view).toMatchObject({ where: { local: false, place: "cloud" }, answer: "out", flags: [] });
  { const u = await ok(get("/api/videos/vid/ai-use")); expect(u).toMatchObject({ video: "vid", steps: 1, cloud: 1, local: 0 }); expect((await ok(get("/api/ai-use"))).video).toBeNull(); } expect((await ok(get("/api/models"))).length).toBe(4); await until((await ok<Job>(call("POST", "/api/steps/s1/rerun", { model: "boxy" }))).id, "ready");
  inject({ engine: {}, runner: {} }); const n = await note(); for (const [m, p, b] of [["GET", "/api/models"], ["POST", "/api/videos/vid/edit", { overrides: { music: { gain: 1 } } }], ["POST", "/api/videos/vid/send", { noteIds: [n.id] }], ["POST", "/api/steps/s1/rerun", {}]] as const) { const r = await call(m, p, b); expect([p, r.status, await r.json()]).toEqual([p, 501, { error: "not built yet" }]); } inject({ engine: kit.engine, runner: kit.runner });
});
test("the event stream sends job and note events; the app falls back to index.html", async () => {
  const r = await get("/api/stream"), rd = r.body!.getReader(), seen = new Set<string>(); let buf = ""; expect(r.headers.get("content-type")).toContain("text/event-stream"); await note(); const j = await edit(); await until(j.id, "ready");
  while (!(seen.has("notes") && seen.has("log") && buf.includes('"state":"ready"'))) { buf += new TextDecoder().decode((await rd.read()).value); for (const m of buf.matchAll(/^data: (.*)$/gm)) try { seen.add(JSON.parse(m[1]).type); } catch { /* cut in two */ } } await rd.cancel();
  expect(await (await get("/v/vid")).text()).toContain("<title>app"); expect((await get("/assets/none.js")).status).toBe(404); expect((await get("/assets/a-12345678.js")).headers.get("cache-control")).toContain("immutable"); expect((await get("/api/none")).status).toBe(404); expect((await call("PATCH", "/api/videos")).status).toBe(405);
});
test("restart: a killed server's job is marked interrupted, its processes end, the queue goes on", async () => {
  const d2 = kit.makeData(), up: ReturnType<typeof Bun.spawn>[] = []; try { const boot = async (...a: string[]) => { const p = Bun.spawn(["bun", path.join(import.meta.dir, "testkit.ts"), d2, ...a], { stdout: "pipe", stderr: "inherit", env: { PATH: process.env.PATH!, HOME: process.env.HOME! } }); up.push(p); const rd = p.stdout.getReader(); let t = ""; while (!/PORT \d+\n/.test(t)) t += new TextDecoder().decode((await rd.read()).value); return { p, url: `http://127.0.0.1:${t.match(/PORT (\d+)/)![1]}` }; };
  const a = await boot("--hang"), tk = fs.readFileSync(path.join(d2, "token"), "utf8"), q = (u: string, p: string, m = "GET", b?: object) => fetch(u + p, { method: m, headers: { authorization: `Bearer ${tk}` }, body: b && JSON.stringify(b) }).then((r) => r.json() as Promise<any>), e = { overrides: { music: { gain: 0.5 } } };
  const j1 = await q(a.url, "/api/videos/vid/edit", "POST", e), j2 = await q(a.url, "/api/videos/vid/edit", "POST", e); const { Database } = await import("bun:sqlite"); let pids: { pid: number; start: string }[] = []; while (!pids.length) { await Bun.sleep(50); const x = new Database(path.join(d2, "studio.db"), { readonly: true }); pids = JSON.parse((x.query("SELECT pids FROM jobs WHERE id=?").get(j1.id) as any).pids); x.close(); }
  await Bun.sleep(150); const tree = [pids[0].pid, ...descendants(pids[0].pid)].map((pid) => ({ pid, start: startTime(pid)! })); a.p.kill("SIGKILL"); await a.p.exited; expect(tree.filter(sameProcess).length).toBe(3);
  const b = await boot(); expect(await q(b.url, `/api/jobs/${j1.id}`)).toMatchObject({ state: "failed", error: expect.stringContaining("Interrupted") }); expect(tree.filter(sameProcess)).toEqual([]); let s2 = ""; for (let i = 0; i < 200 && s2 !== "ready"; i++) { await Bun.sleep(25); s2 = (await q(b.url, `/api/jobs/${j2.id}`)).state; } expect(s2).toBe("ready");
  b.p.kill("SIGTERM"); expect(await b.p.exited).toBe(0); } finally { for (const p of up) p.kill("SIGKILL"); fs.rmSync(d2, { recursive: true, force: true }); }
}, 30_000);
test("dictation is off, with a plain reason, until a speech worker is set up", async () => {
  const r = await fetch(`${base}/api/dictate`, { method: "POST", headers: { ...H(), "content-type": "audio/webm" }, body: "x" }); expect(r.status).toBe(501); expect((await r.json() as any).error).toContain("STUDIO_WHISPER_PY");
  expect((await fetch(`${base}/api/dictate`, { method: "POST", headers: { ...H(), "content-type": "text/html" }, body: "x" })).status).toBe(415);
});
