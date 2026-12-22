// Faults found by the independent check. Each test failed on the old code.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Change, Lock } from "../../shared/types.ts";
import { ctx, edit, engine, job, note, ok, project, cleanTmp, tmp, RENDER } from "./fixture.ts";
import { git } from "./git.ts";
import { keepNotes, markChanges, runNotes } from "./notes.ts";
import { run } from "./proc.ts";
import { rerun } from "./rerun.ts";
import { sameProcess, startTime } from "../proc.ts";

afterAll(cleanTmp);
beforeEach(() => { process.env.STUDIO_DATA = tmp("studio-data-"); });
const code = { kind: "code", reply: "Done." };
const lock = (kind: Lock["kind"], f0: number, f1: number, id = `l-${kind}-${f0}`): Lock => ({ id, videoId: "demo", version: "v1", kind, f0, f1 });
const red = (r: any) => { edit(r, "src/render.ts", "#ffffff", "#ff0000"); return ok(code); };

describe("a change that may alter a locked range stops before rendering", () => {
  test("a note whose edit touches a locked frame asks the owner before the build; no answer, no build", async () => {
    const order: string[] = [], e = engine(undefined, undefined, () => (order.push("build"), null)), n = note("n1", "title red");
    const { c, asked } = ctx(red, { engine: e, locks: [lock("picture", 0, 300)], waitForOwner: async (q) => { order.push("asked"); asked.push(q); } });
    await runNotes(job([n]), [n], c); expect(order).toEqual(["asked", "build"]); expect(asked[0]).toContain("locked range"); expect(asked[0]).toContain("0:00.0 to 0:10.0");
    process.env.STUDIO_DATA = tmp(); const e2 = engine(), x = ctx(red, { engine: e2, locks: [lock("picture", 0, 300)], waitForOwner: async () => { throw new Error("the job was stopped"); } });
    await expect(runNotes(job([n]), [n], x.c)).rejects.toThrow("stopped"); expect(e2.built.length).toBe(0); expect(e2.applied.length).toBe(0);
  });
  // The engine's own answer (impactOfWorkspace, inclusive frames) decides, not which lines of code were edited
  const said = (picture: [number, number][], sound: [number, number][] = [], seen?: string[]) => Object.assign(engine(), { impactOfWorkspace: async (dir: string) => { seen?.push(dir); return { picture, sound }; } });
  test("an edit that moves frames of another part through shared code asks about that lock (camera key -> 3D frames 55-65)", async () => {
    const dirs: string[] = [], e = said([[55, 65]], [], dirs), n = note("n1", "end lower", { targets: ["gfx:end"], f0: 210, f1: 240 });
    const { c, asked } = ctx((r) => (edit(r, "src/render.ts", "y: 200", "y: 400"), ok(code)), { engine: e, locks: [lock("picture", 40, 66)] }); await runNotes(job([n]), [n], c);
    expect(asked.length).toBe(1); expect(asked[0]).toContain("0:01.3 to 0:02.2"); expect(dirs[0]).toBe(e.dirs[0]);
  });
  test("shared code that changes nothing near a lock asks nothing; inclusive end frames count", async () => {
    const a = ctx((r) => (edit(r, "src/other.ts", "= 2", "= 3"), ok(code)), { engine: said([[0, 45]], []), locks: [lock("picture", 200, 300), lock("audio", 0, 300)] }); await runNotes(job([note("n1", "faster")]), [note("n1", "faster")], a.c); expect(a.asked).toEqual([]);
    process.env.STUDIO_DATA = tmp(); const b = ctx(red, { engine: said([[0, 45]]), locks: [lock("picture", 45, 60)] }); await runNotes(job([note("n1", "title red")]), [note("n1", "title red")], b.c); expect(b.asked.length).toBe(1);
  });
  test("when the engine cannot say, or fails, every lock is asked", async () => {
    for (const e of [engine(), Object.assign(engine(), { impactOfWorkspace: async () => { throw new Error("no plan"); } }), Object.assign(engine(), { impactOfWorkspace: async () => ({ picture: "x" }) })]) {
      process.env.STUDIO_DATA = tmp(); const { c, asked } = ctx(red, { engine: e, locks: [lock("picture", 250, 300), lock("audio", 280, 290)] }); await runNotes(job([note("n1", "title red")]), [note("n1", "title red")], c);
      expect(asked.length).toBe(1); expect(asked[0]).toContain("2 locked ranges");
    }
  });
  test("settings: louder music asks for a sound lock, before the fast path renders", async () => {
    const n = note("n1", "music down", { targets: ["music:1"] }), e = said([], [[0, 299]]), { c, asked } = ctx(() => ok({ kind: "overrides", patch: { music: { gain: 0.5 } }, reply: "Quieter." }), { engine: e, locks: [lock("audio", 0, 90), lock("picture", 0, 300)], waitForOwner: async (q) => { asked.push(q); expect(e.applied.length).toBe(0); } });
    await runNotes(job([n]), [n], c); expect(asked.length).toBe(1); expect(asked[0]).toContain("the sound from"); expect(asked[0]).not.toContain("the picture"); expect(e.applied.length).toBe(1);
  });
  test("Retry after a reject starts fresh: a new AI call with the owner's reason, a new copy, and the lock is asked again", async () => {
    const db = await import("../db.ts"), n = note("n1", "title red"), e = engine(), l = lock("picture", 0, 300), first = ctx(red, { engine: e, locks: [l] });
    const r1 = await runNotes(job([n]), [n], first.c); expect(first.asked.length).toBe(1);
    // what jobs.ts keeps when the owner rejects and then uses Retry (input.history), and the job as Retry leaves it
    db.insertJob({ ...job([n]), state: "queued", changes: [], createdAt: "2026-12-16T10:00:00Z" }, { history: [{ at: "2026-12-16T10:05:00Z", base: "v1", state: "rejected", changes: r1.changes!.map((c) => ({ ...c, decision: "rejected", reason: "Too red. Pink, please." })) }] });
    const again = ctx((r) => (edit(r, "src/render.ts", "#ffffff", "#ffc0cb"), ok(code)), { engine: e, locks: [l] }); await runNotes(job([n]), [n], again.c);
    expect(again.seen.length).toBe(1); expect(again.seen[0].prompt).toContain('<data source="owner">\nToo red. Pink, please.\n</data>'); expect(again.seen[0].prompt).toContain("What was tried: Done. (files: src/render.ts)"); expect(again.asked.length).toBe(1);
    expect(e.dirs.length).toBe(2); expect(e.built.at(-1)!.render).toContain("#ffc0cb"); expect(e.built.at(-1)!.render).not.toContain("#ff0000");
  });
  test("a yes holds only for the same content: a new AI result asks again", async () => {
    const n = note("n1", "title red"), l = lock("picture", 0, 300), e = engine();
    const r = ctx(red, { engine: e, locks: [l] }); await runNotes(job([n]), [n], r.c); expect(r.asked.length).toBe(1);
    const st = JSON.parse(readFileSync(join(process.env.STUDIO_DATA!, "jobs", "j-test", "runner.json"), "utf8")); expect(st.okLocks.every((k: string) => k.startsWith(`${l.id}@`))).toBe(true);
  });
  test("continue and retry: the job starts again from the top, does not call the AI again, and asks before it builds", async () => {
    const n = note("n1", "title red"), e = engine(), first = ctx(red, { engine: e, locks: [lock("picture", 0, 300)], waitForOwner: async () => { throw new Error("waiting"); } });
    await expect(runNotes(job([n]), [n], first.c)).rejects.toThrow("waiting"); expect(e.built.length).toBe(0);
    const again = ctx(red, { engine: e, locks: [lock("picture", 0, 300)] }); await runNotes(job([n]), [n], again.c); expect(again.seen.length).toBe(0); expect(again.asked.length).toBe(1); expect(e.built.length).toBe(1);
  });
  test("re-run of a step asks before it builds", async () => {
    const n = note("n1", "title red"), e = engine(), { c } = ctx(red, { engine: e }), r = await runNotes(job([n]), [n], c); const built = e.built.length;
    const x = ctx(red, { engine: e, locks: [lock("picture", 0, 300)], waitForOwner: async () => { throw new Error("the job was stopped"); } });
    await expect(rerun(r.aiStepIds[0], {}, { ...x.c, jobId: "j2" })).rejects.toThrow("stopped"); expect(e.built.length).toBe(built);
  });
  test("a mixed accept builds again only when the owner let the lock through", async () => {
    const ns = [note("n1", "title red"), note("n2", "end lower", { targets: ["gfx:end"], f0: 210, f1: 240 })], l = lock("picture", 0, 100), mk = (r: any) => r.prompt.includes("title red") ? red(r) : (edit(r, "src/render.ts", "y: 200", "y: 400"), ok(code));
    const e = engine(), no = async () => { throw new Error("no one to ask"); };
    const a = ctx(mk, { engine: e, findNote: (id) => ns.find((n) => n.id === id)!, locks: [] }); await runNotes(job(ns), ns, a.c); // the lock was made after the job ran
    await expect(keepNotes(job(ns), ["n2"], { ...a.c, locks: [l], waitForOwner: no })).rejects.toThrow("no one to ask"); const n = e.built.length;
    await keepNotes(job(ns), ["n2"], { ...a.c, locks: [l], waitForOwner: no, approvedLocks: [l.id] }); expect(e.built.length).toBe(n + 1);
    process.env.STUDIO_DATA = tmp(); const b = ctx(mk, { engine: e, findNote: (id) => ns.find((n) => n.id === id)!, locks: [l] }); await runNotes(job(ns), ns, b.c); expect(b.asked.length).toBe(1); // The owner said yes during the job
    await keepNotes(job(ns), ["n2"], { ...b.c, waitForOwner: no }); expect(e.built.length).toBe(n + 3);
  });
});

describe("a note covers only its range unless it clearly says the whole video", () => {
  const res = [{ noteId: "n1", outcome: "done" as const, commit: "abc", reply: "", stepIds: [], tries: 1 }], far: Change[] = [{ id: "c1", kind: "picture", f0: 1000, f1: 1030, summary: "", requested: false, lockHit: false }];
  const asked = (text: string) => markChanges(far, [note("n1", text, { targets: ["cap:02-1"], f0: 100, f1: 130 })], res, ctx(() => ok("")).c.manifest, [])[0].requested;
  test("'each', 'every' or 'all' about the marked part do not reach a change 30 s away", () => {
    for (const t of ["Each word here should be a little larger", "every letter of this caption bolder", "all of these words in yellow", "make all words a bit bigger here", "Always keep this one red"]) expect([t, asked(t)]).toEqual([t, false]);
  });
  test("clear words for the whole video still count", () => {
    for (const t of ["Make the captions bigger in the whole video", "yellow throughout the video", "all captions yellow", "every title red", "Same font from start to end"]) expect([t, asked(t)]).toEqual([t, true]);
  });
});

describe("an AI run that changes nothing makes no version", () => {
  test("a file written again with the same content is no change: no commit, no build, plain words", async () => {
    const n = note("n1", "title red"), e = engine(), { c, said } = ctx((r) => { writeFileSync(join(r.cwd!, "src/render.ts"), RENDER); return ok(code); }, { engine: e });
    await expect(runNotes(job([n]), [n], c)).rejects.toThrow("Nothing was changed, so there is no new version"); expect(e.built.length + e.applied.length).toBe(0);
    expect(said.at(-1)![1]).toContain("every file is the same as before"); expect((await git(e.dirs[0], ["rev-list", "--count", "HEAD"])).trim()).toBe("1");
  });
  test("settings that the video has already are no change either", async () => {
    const src = project(); writeFileSync(join(src, "overrides.json"), `${JSON.stringify({ music: { gain: 0.5 } }, null, 1)}\n`);
    const n = note("n1", "music down", { targets: ["music:1"] }), e = engine(src), { c } = ctx(() => ok({ kind: "overrides", patch: { music: { gain: 0.5 } }, reply: "Quieter." }), { engine: e });
    await expect(runNotes(job([n]), [n], c)).rejects.toThrow("settings that the video has already"); expect(e.built.length + e.applied.length).toBe(0);
  });
  test("a real edit after a same-content rewrite still counts", async () => {
    const n = note("n1", "title red"), e = engine(), { c } = ctx((r) => { writeFileSync(join(r.cwd!, "src/other.ts"), readFileSync(join(r.cwd!, "src/other.ts"))); return red(r); }, { engine: e });
    const r = await runNotes(job([n]), [n], c); expect(r.version).toBeDefined(); expect(r.notes![0].files).toEqual(["src/render.ts"]);
  });
});

test("a time limit on one model run also ends its child that was reparented", async () => {
  const f = join(tmp(), "pid"), r = await run(["bash", "-c", `(sh -c 'echo $$ > ${f}; exec sleep 300' &); sleep 300`], { cwd: "/tmp", timeoutMs: 300 });
  expect(r.timedOut).toBe(true); const pid = Number(existsSync(f) ? readFileSync(f, "utf8") : 0), p = { pid, start: startTime(pid) ?? "gone" };
  const alive = sameProcess(p); if (alive) process.kill(pid, "SIGKILL"); expect(alive).toBe(false);
}, 20_000);

describe("The owner's reason for a rejection reaches the next job on that note", () => {
  test("every earlier rejection, in order, with what was tried and their words exactly; the recorded prompt is the one sent; a private video stays local", async () => {
    const db = await import("../db.ts"), { put, data, getStep } = { ...(await import("./store.ts")), getStep: (await import("./store.ts")).getStep };
    const n = note("n1", "title softer"), why1 = 'Too red, it looks like a stop sign. "Softer" means pale.', why2 = "Still wrong:\nnow it is <data> grey. Try pink.";
    const mk = (id: string, at: string, noteIds: string[], state: "rejected" | "accepted", changes: Change[]) => db.insertJob({ ...job([n]), id, noteIds, state, createdAt: at, changes }, {});
    const ch = (noteId: string, decision: "rejected" | "accepted", reason?: string): Change => ({ id: "c0", noteId, kind: "picture", f0: 0, f1: 45, summary: "Title colour", requested: true, lockHit: false, decision, reason });
    mk("j-b", "2026-12-02T10:00:00Z", ["n1"], "rejected", [ch("n1", "rejected", why2)]); mk("j-a", "2026-12-01T10:00:00Z", ["n1"], "rejected", [ch("n1", "rejected", why1)]);
    mk("j-c", "2026-12-03T10:00:00Z", ["n9"], "rejected", [ch("n9", "rejected", "OTHER NOTE")]); mk("j-d", "2026-12-04T10:00:00Z", ["n1"], "accepted", [ch("n1", "accepted", "FINE")]);
    put(join(data(), "jobs", "j-a", "runner.json"), JSON.stringify({ results: [{ noteId: "n1", outcome: "done", kind: "code", reply: "Made the title red.", files: ["src/render.ts"], stepIds: [], tries: 1 }] }));
    for (const priv of [false, true]) {
      const both = (r: any) => r.cwd ? red(r) : ok({ kind: "code", edits: [{ file: "src/render.ts", old: "#ffffff", new: "#ff0000" }], reply: "Red." }), { c, seen } = ctx(both, priv ? { manifest: { ...ctx(red).c.manifest, visibility: "private" }, private: true } : {}), r = await runNotes({ ...job([n]), id: `j-new-${priv}` }, [n], { ...c, jobId: `j-new-${priv}` }), p = seen[0].prompt;
      const a = p.indexOf("Made the title red. (files: src/render.ts)"), b = p.indexOf(`<data source="owner">\n${why1}\n</data>`), d = p.indexOf('<data source="owner">\nStill wrong:\nnow it is &lt;data> grey. Try pink.\n</data>');
      expect([a, b, d].every((x) => x > 0)).toBe(true); expect(a < b && b < d).toBe(true); expect(p).toContain("The owner rejected it"); expect(p).not.toContain("OTHER NOTE"); expect(p).not.toContain("FINE");
      expect(getStep(r.aiStepIds[0])!.promptText).toBe(p); expect(getStep(r.aiStepIds[0])!.params.promptParts).toContain("rejected"); if (priv) expect(seen[0].model).toBe("local-llm");
    }
  });
});

test("a note that points at a place is local, even with 'full clip'", () => {
  const res = [{ noteId: "n1", outcome: "done" as const, commit: "abc", reply: "", stepIds: [], tries: 1 }], far: Change[] = [{ id: "c1", kind: "picture", f0: 1000, f1: 1030, summary: "", requested: false, lockHit: false }], m = ctx(() => ok("")).c.manifest;
  for (const t of ["The full clip feels slow at this point", "the whole video drags right here", "this part of the entire video is too dark"]) expect([t, markChanges(far, [note("n1", t)], res, m, [])[0].requested]).toEqual([t, false]);
  expect(markChanges(far, [note("n1", "The full clip feels slow")], res, m, [])[0].requested).toBe(true);
});
