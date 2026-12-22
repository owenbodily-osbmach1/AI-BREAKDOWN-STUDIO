// Two or more notes in one job: each change goes to the note whose own commit makes it. Each test failed on the old code.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Change, Job, Note } from "../../shared/types.ts";
import * as db from "../db.ts";
import { inject } from "../modules.ts";
import { ctx, edit, engine, job, manifest, note, ok, cleanTmp, tmp, RENDER } from "./fixture.ts";
import { git } from "./git.ts";
import { keepChanges } from "./index.ts";
import { rejectionsOf, runNotes } from "./notes.ts";
import { put } from "./store.ts";

afterAll(cleanTmp);
beforeEach(() => { process.env.STUDIO_DATA = tmp("studio-data-"); put(join(process.env.STUDIO_DATA!, "manifests/demo.json"), JSON.stringify(manifest())); });
type C = Change & { noteIds?: string[] };
// What each edit really changes, as the engine would say it (inclusive frames). The fake engine reads the workspace.
const EDITS: Record<string, { file: string; a: string; b: string; picture: [number, number] }> = {
  red: { file: "src/render.ts", a: "#ffffff", b: "#ff0000", picture: [0, 44] },
  big: { file: "src/render.ts", a: "middle = 1", b: "middle = 5", picture: [0, 44] },
  low: { file: "src/render.ts", a: "y: 200", b: "y: 400", picture: [205, 249] },
  fast: { file: "src/other.ts", a: "= 2", b: "= 3", picture: [100, 129] },
  pink: { file: "src/render.ts", a: "#ff0000", b: "#ff00ff", picture: [0, 44] }, // only works on top of "red"
};
const impactOfWorkspace = async (d: string) => ({ picture: Object.values(EDITS).filter((x) => readFileSync(join(d, x.file), "utf8").includes(x.b)).map((x) => x.picture), sound: [] as [number, number][] });
const span = (k: keyof typeof EDITS) => ({ kind: "picture" as const, f0: EDITS[k].picture[0], f1: EDITS[k].picture[1] + 1 });

/** Run one job with these notes; each note's text names its edit, or "same" for a rewrite with no change. */
async function run(ns: Note[], changes: ReturnType<typeof span>[]) {
  const e = Object.assign(engine(undefined, changes), { impactOfWorkspace }); inject({ engine: e }); for (const n of ns) db.insertNote(n);
  const { c } = ctx((r) => { const k = ns.find((n) => r.prompt.includes(`"${n.text}"`))!.text.split(" ")[0]; if (k === "same") { const p = join(r.cwd!, "src/render.ts"); require("node:fs").writeFileSync(p, readFileSync(p)); } else edit(r, EDITS[k].file, EDITS[k].a, EDITS[k].b); return ok({ kind: "code", reply: `Did ${k}.` }); }, { engine: e, findNote: (id) => ns.find((n) => n.id === id)! });
  const r = await runNotes(job(ns), ns, c), built = e.built.at(-1)!.dir;
  for (const ch of r.changes!) await git(built, ["merge-base", "--is-ancestor", ch.commit!, "HEAD"]); // throws when the commit is not on the built branch
  return { e, r, changes: r.changes as C[], c };
}
/** The owner rejects the changes of these notes with a reason and accepts the rest; the rebuild keeps only what they accepted. */
async function decide(ns: Note[], changes: C[], reject: string[], e: ReturnType<typeof engine>) {
  const j: Job = { ...job(ns), state: "ready", changes: changes.map((c) => ({ ...c, decision: (c.noteIds ?? [c.noteId!]).some((n) => reject.includes(n)) ? "rejected" : "accepted", reason: (c.noteIds ?? [c.noteId!]).some((n) => reject.includes(n)) ? "Not like this." : undefined })) as Change[] };
  const k = await keepChanges("demo", j, j.changes.filter((c) => c.decision === "accepted"), () => {}), keepDir = e.built.at(-1)!.dir;
  for (const ch of k.changes) await git(keepDir, ["merge-base", "--is-ancestor", ch.commit!, "HEAD"]);
  // Retry: the reason reaches exactly the rejected notes
  db.insertJob({ ...j, id: "j-old", state: "rejected", createdAt: "2026-12-17T08:00:00Z" }, {});
  const why = async (n: Note) => (await rejectionsOf({ ...ctx(() => ok("")).c, jobId: "j-retry" }, n.id)).map((x) => x.reason);
  for (const n of ns) expect([n.id, await why(n)]).toEqual([n.id, reject.includes(n.id) ? ["Not like this."] : []]);
  return e.built.at(-1)!.render + readFileSync(join(keepDir, "src/other.ts"), "utf8");
}
const units = (cs: C[]) => cs.map((c) => [c.f0, c.noteIds ?? [c.noteId]]);

describe("each change goes to the note that made it", () => {
  test("two notes far apart, in two files", async () => {
    const ns = [note("n1", "red title"), note("n2", "fast thing", { targets: ["gfx:end"], f0: 210, f1: 240 })], { e, changes } = await run(ns, [span("red"), span("fast")]);
    expect(units(changes)).toEqual([[0, ["n1"]], [100, ["n2"]]]); expect(changes.map((c) => c.requested)).toEqual([true, false]); // n2's change is outside its range: flagged
    const out = await decide(ns, changes, ["n2"], e); expect(out).toContain("#ff0000"); expect(out).toContain("= 2;");
  });
  test("a change of the second note inside the first note's range still goes to the second note", async () => {
    const ns = [note("n1", "low end", { f0: 95, f1: 135, targets: [] }), note("n2", "fast thing", { targets: ["gfx:end"], f0: 210, f1: 240 })], { e, changes } = await run(ns, [span("fast"), span("low")]);
    expect(units(changes)).toEqual([[100, ["n2"]], [205, ["n1"]]]); expect(changes.map((c) => c.requested)).toEqual([false, false]);
    const out = await decide(ns, changes, ["n1"], e); expect(out).toContain("y: 200"); expect(out).toContain("= 3;");
  });
  test("two notes on the same frames are one unit; a third note far away stays its own", async () => {
    const ns = [note("n1", "red title"), note("n2", "big title"), note("n3", "low end", { targets: ["gfx:end"], f0: 210, f1: 240 })], { e, changes } = await run(ns, [span("red"), span("low")]);
    expect(units(changes)).toEqual([[0, ["n1", "n2"]], [205, ["n3"]]]);
    const out = await decide(ns, changes, ["n1", "n2"], e); expect(out).toContain("y: 400"); expect(out).not.toContain("#ff0000"); expect(out).not.toContain("middle = 5");
  });
  test("a note that changes nothing gets no change", async () => {
    const ns = [note("n1", "red title"), note("n2", "same again")], { r, changes } = await run(ns, [span("red")]);
    expect(units(changes)).toEqual([[0, ["n1"]]]); expect(r.notes!.map((n) => n.outcome)).toEqual(["done", "failed"]);
  });
  test("a later note in the same file as the first: other lines stay apart, the same line cannot be built apart", async () => {
    const ns = [note("n1", "red title"), note("n2", "low end", { targets: ["gfx:end"], f0: 210, f1: 240 })], a = await run(ns, [span("red"), span("low")]);
    expect(units(a.changes)).toEqual([[0, ["n1"]], [205, ["n2"]]]); const out = await decide(ns, a.changes, ["n1"], a.e); expect(out).toContain("y: 400"); expect(out).toContain("#ffffff");
    process.env.STUDIO_DATA = tmp(); put(join(process.env.STUDIO_DATA!, "manifests/demo.json"), JSON.stringify(manifest()));
    const ms = [note("m1", "red title"), note("m2", "pink title"), note("m3", "low end", { targets: ["gfx:end"], f0: 210, f1: 240 })], b = await run(ms, [span("red"), span("low")]);
    expect(units(b.changes)).toEqual([[0, ["m1", "m2", "m3"]], [205, ["m1", "m2", "m3"]]]); // m2 needs m1: the engine cannot say what m2 alone does, so one answer covers the job
    expect(RENDER).toContain("#ffffff");
  });
});

// Two settings notes far apart. Both commits touch overrides.json, so the second one
// does not replay alone; they were joined into one unit. Settings are now put on the base by themselves.
test("two settings notes far apart stay two units, and each can be kept without the other", async () => {
  const sizes: Record<string, [number, number]> = { "gfx:title": [0, 59], "gfx:end": [200, 299] };
  const e = Object.assign(engine(undefined, [{ kind: "picture", f0: 0, f1: 60 }, { kind: "picture", f0: 200, f1: 300 }]), {
    impactOfWorkspace: async (d: string) => ({ picture: Object.entries(JSON.parse(readFileSync(join(d, "overrides.json"), "utf8")).graphics ?? {}).map(([g]) => sizes[g]), sound: [] as [number, number][] }) });
  inject({ engine: e }); const ns = [note("n1", "title smaller"), note("n2", "end smaller", { targets: ["gfx:end"], f0: 210, f1: 240 })]; for (const n of ns) db.insertNote(n);
  const logs: string[] = [], { c } = ctx((r) => ok({ kind: "overrides", patch: { graphics: { [r.prompt.includes("title smaller") ? "gfx:title" : "gfx:end"]: { scale: 0.85 } } }, reply: "Smaller." }), { engine: e, log: (l) => logs.push(l), findNote: (id) => ns.find((n) => n.id === id)! });
  const r = await runNotes(job(ns), ns, c), cs = r.changes as C[]; expect(units(cs)).toEqual([[0, ["n1"]], [200, ["n2"]]]); expect(logs.join(" ")).not.toContain("cannot be split");
  for (const [keep, drop] of [["gfx:title", "n2"], ["gfx:end", "n1"]]) { await keepChanges("demo", { ...job(ns), state: "ready", changes: cs.map((x) => ({ ...x, decision: x.noteId === drop ? "rejected" : "accepted" })) as Change[] }, cs.filter((x) => x.noteId !== drop), () => {}); expect(Object.keys(e.applied.at(-1)!.graphics!)).toEqual([keep]); }
});
test("when notes cannot be split, the reason is in the job log", async () => {
  const ms = [note("m1", "red title"), note("m2", "pink title")], logs: string[] = [], e = Object.assign(engine(undefined, [span("red")]), { impactOfWorkspace }); inject({ engine: e });
  const { c } = ctx((r) => { const k = r.prompt.includes('"red title"') ? "red" : "pink"; edit(r, EDITS[k].file, EDITS[k].a, EDITS[k].b); return ok({ kind: "code", reply: "x" }); }, { engine: e, log: (l) => logs.push(l) });
  await runNotes(job(ms), ms, c); expect(logs.join(" ")).toContain("note m2: its code does not apply without an earlier note's code");
});
