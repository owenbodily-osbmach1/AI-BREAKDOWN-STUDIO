/** Faults found by a review that the server must stop by itself: a double press makes one job, and Home knows a waiting run from a working one. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { Job, Note, VideoManifest } from "../shared/types.ts";
import * as kit from "./testkit.ts";

const dir = kit.makeData(); process.env.STUDIO_DATA = dir;
const { startServer } = await import("./server.ts");
const kept: string[][] = [];
const applied: any[] = [];
let slowKeep = 0; // ms the engine takes to build a mix of accepted changes // the settings each edit build was given
// the fake engine keeps the settings of each version as the real one does: the base's settings with the edit's on top
const settings = (v: string) => { try { return JSON.parse(fs.readFileSync(path.join(dir, "videos/vid/versions", `${v}.json`), "utf8")).ov; } catch { return {}; } };
const merged = (a: any, b: any): any => { const o = structuredClone(a ?? {}); for (const [k, v] of Object.entries(b ?? {})) o[k] = v && typeof v === "object" && !Array.isArray(v) ? merged(o[k], v) : v; return o; }; // the changes keepChanges was asked to build
const prompts: { note: string; text: string }[] = []; // the "earlier tries" part of each prompt, as the real prompt builder writes it
let s: Awaited<ReturnType<typeof startServer>>, base = "", token = "";
const req = (m: string, p: string, body?: unknown) => fetch(base + p, { method: m, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
const ok = async <T = any>(r: Promise<Response>): Promise<T> => { const x = await r, t = await x.text(); if (x.status !== 200) throw new Error(`${x.status} ${t}`); return JSON.parse(t); };
const until = async (id: string, ...states: string[]): Promise<Job> => { for (let i = 0; i < 400; i++) { const j = await ok<Job>(req("GET", `/api/jobs/${id}`)); if (states.includes(j.state)) return j; await Bun.sleep(25); } throw new Error(`job ${id} did not reach ${states}`); };
const jobs = () => ok<Job[]>(req("GET", "/api/jobs?video=vid")), versions = async () => (await ok<VideoManifest>(req("GET", "/api/videos/vid"))).versions.length;
const twice = <T,>(f: () => Promise<T>) => Promise.all([f(), f()]);

beforeAll(async () => { const dist = path.join(dir, "dist"); fs.mkdirSync(dist, { recursive: true }); fs.writeFileSync(path.join(dist, "index.html"), "<title>app</title>"); s = await startServer({ port: 0, dist, modules: { engine: { ...kit.engine, keepChanges: async (v: string, job: Job) => { await Bun.sleep(slowKeep); return kit.engine.buildFrom!("", v, job.base, () => {}); }, applyOverrides: async (...x: Parameters<NonNullable<typeof kit.engine.applyOverrides>>) => { applied.push(structuredClone(x[2])); const r = await kit.engine.applyOverrides!(...x); fs.mkdirSync(path.join(dir, "videos/vid/versions"), { recursive: true }); fs.writeFileSync(path.join(dir, "videos/vid/versions", `${r.version.id}.json`), JSON.stringify({ ov: merged(settings(x[1]), x[2]) })); return r; }, makeTakes: async (...a: Parameters<NonNullable<typeof kit.engine.makeTakes>>) => { await Bun.sleep(kit.fake.delay); return kit.engine.makeTakes!(...a); } }, runner: { ...kit.runner, keepChanges: async (v: string, job: Job, yes: Job["changes"]) => { kept.push(yes.map((c) => c.id)); await Bun.sleep(slowKeep); return kit.engine.buildFrom!("", v, job.base, () => {}); }, runNotes: async (...a: Parameters<NonNullable<typeof kit.runner.runNotes>>) => { const { rejectionsOf } = await import("./runner/notes.ts"), { rejectedText } = await import("./runner/prompt.ts"); for (const n of a[1]) prompts.push({ note: n.id, text: rejectedText(await rejectionsOf(a[2] as any, n.id)) ?? "" }); const r = await kit.runner.runNotes!(...a); return a[1].some((n) => n.text.includes("no change")) ? { ...r, changes: [] } : r; }, rerun: async (...a: Parameters<NonNullable<typeof kit.runner.rerun>>) => { await Bun.sleep(kit.fake.delay); return kit.runner.rerun!(...a); } } }, buildMedia: false }); base = `http://127.0.0.1:${s.port}`; token = fs.readFileSync(path.join(dir, "token"), "utf8").trim(); });
const db = await import("./db.ts"), { rejectionsOf } = await import("./runner/notes.ts");
const rejectAllOfEmpty = async () => {
  const n = await ok<Note>(req("POST", "/api/videos/vid/notes", { frame: 100, f0: 90, f1: 120, targets: ["gfx:b"], text: "This needs no change, says the AI" })), j = await ok<Job>(req("POST", "/api/videos/vid/send", { noteIds: [n.id] }));
  const r = await until(j.id, "ready"); expect(r.changes).toEqual([]);
  expect((await ok<Job>(req("POST", `/api/jobs/${j.id}/decide`, { all: true, accept: false, reason: "It does need a change: make it red." }))).state).toBe("rejected"); return { n, j };
};
afterAll(async () => { await s.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

test("a double press on Apply makes one job and one version", async () => {
  kit.fake.delay = 300; const n0 = (await jobs()).length, v0 = await versions(), ov = { graphics: { "gfx:a": { text: "Hi", scale: 1.2 } } };
  const [a, b] = await twice(() => ok<Job>(req("POST", "/api/videos/vid/edit", { overrides: ov, press: "tab1:edit:0" })));
  expect(b.id).toBe(a.id); expect((await jobs()).length).toBe(n0 + 1); await until(a.id, "ready"); expect(await versions()).toBe(v0 + 1);
  // the same change without a press key (another client, a script) is a new job, also while the first one runs
  const [x, y] = await twice(() => ok<Job>(req("POST", "/api/videos/vid/edit", { overrides: { music: { gain: 0.3 } } }))); expect(y.id).not.toBe(x.id); await until(x.id, "ready"); await until(y.id, "ready");
  // the same change pressed again later, after the first one is done, is a new job
  const c = await ok<Job>(req("POST", "/api/videos/vid/edit", { overrides: { graphics: { "gfx:a": { scale: 1.2, text: "Hi" } } } })); expect(c.id).not.toBe(a.id); await until(c.id, "ready"); kit.fake.delay = 0;
});
test("a double press on takes, Send and re-run makes one job each", async () => {
  kit.fake.delay = 300;
  const [t1, t2] = await twice(() => ok<Job>(req("POST", "/api/videos/vid/takes", { line: 1, n: 2, press: "tab1:takes1:3" }))); expect(t2.id).toBe(t1.id); await until(t1.id, "ready");
  const n = await ok<Note>(req("POST", "/api/videos/vid/notes", { frame: 40, f0: 30, f1: 60, targets: ["gfx:a"], text: "Make it bigger" }));
  const [s1, s2] = await twice(() => ok<Job>(req("POST", "/api/videos/vid/send", { noteIds: [n.id], press: "tab1:send:4" }))); expect(s2.id).toBe(s1.id); await until(s1.id, "ready");
  const [r1, r2] = await twice(() => ok<Job>(req("POST", "/api/steps/s1/rerun", { prompt: "a longer prompt" }))); expect(r2.id).toBe(r1.id); await until(r1.id, "ready");
  const [d1, d2] = await Promise.all([req("POST", `/api/jobs/${s1.id}/decide`, { all: true, accept: true }), req("POST", `/api/jobs/${s1.id}/decide`, { all: true, accept: true })]);
  expect([d1.status, d2.status].sort()).toEqual([200, 409]); expect((await ok<Job>(req("GET", `/api/jobs/${s1.id}`))).state).toBe("accepted"); kit.fake.delay = 0;
});
test("Home tells a run that waits for the owner from a working AI and from a direct change", async () => {
  const row = async () => (await ok<any[]>(req("GET", "/api/videos"))).find((v) => v.id === "vid");
  for (const j of await jobs()) if (j.state === "ready") await ok(req("POST", `/api/jobs/${j.id}/decide`, { all: true, accept: false }));
  for (const j of await jobs()) if (j.state === "ready") await ok(req("POST", `/api/jobs/${j.id}/decide`, { all: true, accept: false }));
  expect(await row()).toMatchObject({ runningJobs: 0, waitingJobs: 0, aiJobs: 0, directJobs: 0 });
  const n = await ok<Note>(req("POST", "/api/videos/vid/notes", { frame: 40, f0: 30, f1: 60, targets: ["gfx:a"], text: "Is the picture right?" })), j = await ok<Job>(req("POST", "/api/videos/vid/send", { noteIds: [n.id] }));
  await until(j.id, "needs_owner"); expect(await row()).toMatchObject({ runningJobs: 1, waitingJobs: 1, aiJobs: 0, directJobs: 0 });
  await ok(req("POST", `/api/jobs/${j.id}/stop`)); kit.fake.delay = 400; const e = await ok<Job>(req("POST", "/api/videos/vid/edit", { overrides: { music: { gain: 0.5 } } }));
  expect(await row()).toMatchObject({ runningJobs: 1, waitingJobs: 0, aiJobs: 0, directJobs: 1 }); await until(e.id, "ready"); expect(await row()).toMatchObject({ runningJobs: 0, waitingJobs: 1, aiJobs: 0, directJobs: 0 });
  const n2 = await ok<Note>(req("POST", "/api/videos/vid/notes", { frame: 40, f0: 30, f1: 60, targets: ["gfx:a"], text: "Make it bigger" })); const a = await ok<Job>(req("POST", "/api/videos/vid/send", { noteIds: [n2.id] }));
  expect(await row()).toMatchObject({ aiJobs: 1, directJobs: 0 }); await until(a.id, "ready"); kit.fake.delay = 0;
});
test("Reject all on a run with no changes keeps the owner's reason with the job", async () => {
  const { j } = await rejectAllOfEmpty(); expect(db.getJobInput(j.id).rejectReason).toBe("It does need a change: make it red."); expect(db.getJob(j.id).question).toBeUndefined();
});
test("that reason reaches the next prompt of the note (rejectionsOf)", async () => {
  const { n } = await rejectAllOfEmpty(), m = await ok<VideoManifest>(req("GET", "/api/videos/vid"));
  const r = await rejectionsOf({ videoId: "vid", jobId: "next", manifest: m } as any, n.id); expect(r.at(-1)?.reason).toBe("It does need a change: make it red.");
});
test("Retry keeps the owner's reject reasons: the next prompt has them word for word, oldest first", async () => {
  const n = await ok<Note>(req("POST", "/api/videos/vid/notes", { frame: 100, f0: 90, f1: 120, targets: ["gfx:b"], text: "Make the label bolder" })), j = await ok<Job>(req("POST", "/api/videos/vid/send", { noteIds: [n.id] }));
  const r1 = "Too thin still. Use the Black weight.", r2 = "Now it is bold, but the colour changed: keep it white.";
  await until(j.id, "ready"); await ok(req("POST", `/api/jobs/${j.id}/decide`, { all: true, accept: false, reason: r1 }));
  await ok(req("POST", `/api/jobs/${j.id}/retry`)); await until(j.id, "ready"); const p1 = prompts.filter((p) => p.note === n.id).at(-1)!.text; expect(p1).toContain(r1);
  await ok(req("POST", `/api/jobs/${j.id}/decide`, { all: true, accept: false, reason: r2 }));
  // "Build it again on vX" in Runs is this same Retry
  await ok(req("POST", `/api/jobs/${j.id}/retry`)); await until(j.id, "ready"); const p2 = prompts.filter((p) => p.note === n.id).at(-1)!.text;
  expect(p2).toContain(r1); expect(p2).toContain(r2); expect(p2.indexOf(r1)).toBeLessThan(p2.indexOf(r2)); expect(db.getJobInput(j.id).history).toHaveLength(2);
  await ok(req("POST", `/api/jobs/${j.id}/decide`, { all: true, accept: false }));
});

// Notes the AI could not build apart are one unit (Change.noteIds): one answer and one reason cover every note of it
const unitJob = async (base?: string) => {
  const mk = (frame: number, text: string) => ok<Note>(req("POST", "/api/videos/vid/notes", { frame, f0: frame - 10, f1: frame + 20, targets: ["gfx:a"], text }));
  const a = await mk(40, "Unit note one"), b = await mk(60, "Unit note two"), c = await mk(120, "A note on its own"), j = await ok<Job>(req("POST", "/api/videos/vid/send", { noteIds: [a.id, b.id, c.id], ...(base ? { base } : {}) }));
  await until(j.id, "ready"); const x = db.getJob(j.id);
  x.changes = [{ id: "u1", noteId: a.id, noteIds: [a.id, b.id], kind: "picture", f0: 30, f1: 80, summary: "both notes", requested: true, lockHit: false }, { id: "u2", noteId: c.id, kind: "picture", f0: 110, f1: 140, summary: "the lone note", requested: true, lockHit: false }];
  db.saveJob(x); return { a, b, c, j };
};
const statusOf = async (id: string) => (await ok<Note[]>(req("GET", "/api/videos/vid/notes"))).find((n) => n.id === id)?.status;
test("accept a unit of two notes, reject the other note: both unit notes are accepted, not open again", async () => {
  const { a, b, c, j } = await unitJob();
  await ok(req("POST", `/api/jobs/${j.id}/decide`, { changeId: "u1", accept: true })); const r = await ok<Job>(req("POST", `/api/jobs/${j.id}/decide`, { changeId: "u2", accept: false, reason: "Leave that one alone." }));
  expect(r.state).toBe("accepted"); expect(kept.at(-1)).toEqual(["u1"]); expect([await statusOf(a.id), await statusOf(b.id), await statusOf(c.id)]).toEqual(["accepted", "accepted", "rejected"]);
});
test("reject a unit of two notes with a reason: both notes are rejected, and the reason reaches the next prompt of each", async () => {
  const { a, b, c, j } = await unitJob();
  await ok(req("POST", `/api/jobs/${j.id}/decide`, { changeId: "u1", accept: false, reason: "Both are too loud now." })); await ok(req("POST", `/api/jobs/${j.id}/decide`, { changeId: "u2", accept: true }));
  expect([await statusOf(a.id), await statusOf(b.id), await statusOf(c.id)]).toEqual(["rejected", "rejected", "accepted"]);
  const m = await ok<VideoManifest>(req("GET", "/api/videos/vid")), ctx = { videoId: "vid", jobId: "next", manifest: m } as any;
  expect(kept.at(-1)).toEqual(["u2"]);
  for (const n of [a, b]) expect((await rejectionsOf(ctx, n.id)).at(-1)?.reason).toBe("Both are too loud now.");
  expect((await rejectionsOf(ctx, c.id)).length).toBe(0);
});

// "Build it again" on a newer version must not undo what the owner accepted in the meantime
const accepted = async (overrides: any) => { const j = await ok<Job>(req("POST", "/api/videos/vid/edit", { overrides })); await until(j.id, "ready"); return ok<Job>(req("POST", `/api/jobs/${j.id}/decide`, { all: true, accept: true })); };
test("Build it again on a newer version applies only this run's own settings; what was accepted since stays", async () => {
  await accepted({ takes: { 1: "t01-1900-aaaaaa" } });
  const cur = (await ok<VideoManifest>(req("GET", "/api/videos/vid"))).versions.find((v) => v.current)!.id;
  // the run sends every setting of its base again (as the reviewed job did), plus its own change
  const j = await ok<Job>(req("POST", "/api/videos/vid/edit", { base: cur, overrides: { takes: { 1: "t01-1900-aaaaaa" }, graphics: { "gfx:a": { text: "BACK TEST" } } } })); await until(j.id, "ready");
  await accepted({ takes: { 1: "t01-1902-bbbbbb" } }); // The owner picks another take of line 1 after the run was made
  applied.length = 0; const r = await ok<Job>(req("POST", `/api/jobs/${j.id}/retry`, {})); expect(r.state).toBe("queued"); await until(j.id, "ready");
  expect(applied).toEqual([{ graphics: { "gfx:a": { text: "BACK TEST" } } }]); // the take of line 1 is not sent again
  expect(settings(db.getJob(j.id).result!).takes).toEqual({ 1: "t01-1902-bbbbbb" });
});
test("Build it again when the newer version changed the same setting: The owner is asked, and their choice is used", async () => {
  const cur = (await ok<VideoManifest>(req("GET", "/api/videos/vid"))).versions.find((v) => v.current)!.id;
  const mk = async () => { const j = await ok<Job>(req("POST", "/api/videos/vid/edit", { base: (await ok<VideoManifest>(req("GET", "/api/videos/vid"))).versions.find((v) => v.current)!.id, overrides: { graphics: { "gfx:a": { text: "MINE", scale: 1.1 } } } })); await until(j.id, "ready"); return j; };
  const a = await mk(), b = await mk(); expect(cur).toBeTruthy();
  await accepted({ graphics: { "gfx:a": { text: "THEIRS" } } });
  for (const [j, keep, want] of [[a, "current", { text: "THEIRS", scale: 1.1 }], [b, "run", { text: "MINE", scale: 1.1 }]] as const) {
    applied.length = 0; const r = await ok<Job>(req("POST", `/api/jobs/${j.id}/retry`, {}));
    expect(r.state).toBe("needs_owner"); expect(r.question).toContain("“MINE”"); expect(r.question).toContain("“THEIRS”"); expect(r.question).toMatch(/the text of the graphic “[^”]+” at \d:\d\d/); expect(r.question).not.toContain("gfx:"); expect(applied).toEqual([]); // nothing is built before the owner chooses
    expect((await req("POST", `/api/jobs/${j.id}/continue`, {})).status).toBe(400); // a plain Continue is not a choice
    await ok(req("POST", `/api/jobs/${j.id}/continue`, { keep })); await until(j.id, "ready");
    expect(settings(db.getJob(j.id).result!).graphics["gfx:a"]).toEqual(want);
  }
});
test("A result built on an older version than its job (a re-run of an old step) cannot be made current: it would undo what was accepted since", async () => {
  const m = await ok<VideoManifest>(req("GET", "/api/videos/vid")), cur = m.versions.find((v) => v.current)!.id, old = m.versions.find((v) => v.id !== cur && !v.current)!.id;
  const j = await ok<Job>(req("POST", "/api/videos/vid/edit", { base: old, overrides: { graphics: { "gfx:a": { text: "FROM AN OLD VERSION" } } } })); await until(j.id, "ready");
  db.saveJob({ ...db.getJob(j.id), base: cur }); // the job says it is on the current version, but its result was built on an old one, as a re-run of an old step does
  const r = await req("POST", `/api/jobs/${j.id}/decide`, { all: true, accept: true }); expect(r.status).toBe(409); expect((await r.json()).error).toContain(`built on ${old}`);
  expect((await ok<VideoManifest>(req("GET", "/api/videos/vid"))).versions.find((v) => v.current)!.id).toBe(cur);
});
// an edit made while an older version was on screen was accepted and wiped everything accepted since
const current = async () => (await ok<VideoManifest>(req("GET", "/api/videos/vid"))).versions.find((v) => v.current)!.id;
test("A run made on an older version cannot become current by any kind of accept; Build it again moves it to the current version", async () => {
  const m = await ok<VideoManifest>(req("GET", "/api/videos/vid")), cur = await current(), old = m.versions.find((v) => v.id !== cur && !v.current)!.id;
  const e = await ok<Job>(req("POST", "/api/videos/vid/edit", { base: old, overrides: { graphics: { "gfx:a": { text: "OLD BASE EDIT" } } } })); await until(e.id, "ready");
  const no = async (id: string, b: any) => { const r = await req("POST", `/api/jobs/${id}/decide`, b); expect(r.status).toBe(409); expect((await r.json()).error).toContain(`Build it again on ${cur}`); };
  await no(e.id, { all: true, accept: true }); await no(e.id, { changeId: "c0", accept: true });
  expect(db.getJob(e.id).changes.every((c) => !c.decision)).toBe(true); expect(await current()).toBe(cur); // no answer saved, nothing switched
  // a notes run: accept one unit, accept all, and keep some (reject one, then accept the other)
  const { j } = await unitJob(old), k0 = kept.length; await no(j.id, { changeId: "u1", accept: true }); await no(j.id, { all: true, accept: true });
  await ok(req("POST", `/api/jobs/${j.id}/decide`, { changeId: "u2", accept: false })); await no(j.id, { changeId: "u1", accept: true }); expect(kept.length).toBe(k0); expect(await current()).toBe(cur);
  // Build it again: on the current version, and then it can be accepted
  const r = await ok<Job>(req("POST", `/api/jobs/${e.id}/retry`, {})); expect(r.base).toBe(cur); if ((await until(e.id, "ready", "needs_owner")).state === "needs_owner") { await ok(req("POST", `/api/jobs/${e.id}/continue`, { keep: "run" })); await until(e.id, "ready"); } // the newer version set the same text: The owner chooses
  await ok(req("POST", `/api/jobs/${e.id}/decide`, { all: true, accept: true })); expect(await current()).toBe(db.getJob(e.id).result!);
});
test("No switch of the current version can come between the check and the switch of an accept", async () => {
  const cur = await current(), other = (await ok<VideoManifest>(req("GET", "/api/videos/vid"))).versions.find((v) => v.id !== cur)!.id, { j } = await unitJob();
  await ok(req("POST", `/api/jobs/${j.id}/decide`, { changeId: "u2", accept: false })); slowKeep = 400; const order: string[] = [];
  const d = req("POST", `/api/jobs/${j.id}/decide`, { changeId: "u1", accept: true }).then((r) => { order.push("accept " + r.status); });
  await Bun.sleep(100); const u = req("POST", "/api/videos/vid/current", { version: other }).then((r) => { order.push("switch " + r.status); }); // Undo while the mix is built
  await Promise.all([d, u]); slowKeep = 0;
  expect(order).toEqual(["accept 200", "switch 200"]); expect(await current()).toBe(other); // the switch waited; the owner's Undo is the last word
});
// a result the owner never accepted could be made current with "Make current" (POST /current)
test("Make current, Undo and Redo only go to originals, accepted results or versions that were current before", async () => {
  const to = (v: string) => req("POST", "/api/videos/vid/current", { version: v }), refused = async (v: string, want: string) => { const r = await to(v); expect(r.status).toBe(409); expect((await r.json()).error).toContain(want); };
  const cur = await current();
  const ready = await ok<Job>(req("POST", "/api/videos/vid/edit", { overrides: { graphics: { "gfx:a": { text: "NOT YET" } } } })); await until(ready.id, "ready");
  await refused(db.getJob(ready.id).result!, `not accepted yet. Compare it with ${cur}`);
  const no = await ok<Job>(req("POST", "/api/videos/vid/edit", { overrides: { graphics: { "gfx:a": { text: "NO" } } } })); await until(no.id, "ready"); await ok(req("POST", `/api/jobs/${no.id}/decide`, { all: true, accept: false }));
  await refused(db.getJob(no.id).result!, "was rejected");
  const yes = await accepted({ graphics: { "gfx:a": { text: "YES" } } }); expect(await current()).toBe(yes.result!);
  await refused(db.getJob(ready.id).result!, `built on ${cur}, an older version. Use “Build it again on ${yes.result}”`); // now outdated
  await ok(to(cur)); expect(await current()).toBe(cur); await ok(to(yes.result!)); expect(await current()).toBe(yes.result!); // Undo and Redo
  await ok(to("v1")); await ok(to(yes.result!)); // an original version from ingest, and back
  expect(await current()).toBe(yes.result!);
});
