import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AiStepFull, Change, Experiment } from "../../shared/types.ts";
import * as db from "../db.ts";
import { inject, type Runner } from "../modules.ts";
import { keepChanges } from "./index.ts";
import { claudeArgs, claudeStdin, parseClaude } from "./claude.ts";
import { explainPick, experimentInfo, makeFuller, startExperiment } from "./experiments.ts";
import { ctx, edit, engine, job, manifest, note, ok, project, cleanTmp, tmp } from "./fixture.ts";
afterAll(cleanTmp);
import { checkRisk } from "./guards.ts";
import { git } from "./git.ts";
import { assertAllowed, callModel, MODELS } from "./models.ts";
import { applyEdits, keepNotes, markChanges, runNotes } from "./notes.ts";
import { checkOverrides, lastJson } from "./overrides.ts";
import { asData, notePrompt, promptDiff, render } from "./prompt.ts";
import { childEnv, run } from "./proc.ts";
import { record, runStep, runTakes } from "./recorder.ts";
import { rerun } from "./rerun.ts";
import { getStep, put } from "./store.ts";

beforeEach(() => { process.env.STUDIO_DATA = tmp("studio-data-"); });
const code = { kind: "code", reply: "Made the title red." };
const SECRET = `sk-ant-${"a1B2".repeat(8)}`;

test("without the claude program the reason says what to do", async () => {
  const p = process.env.PATH; process.env.PATH = tmp(); try { expect(await callModel({ model: "claude-opus-5-6", prompt: "x" } as any)).toMatchObject({ status: "failed", error: expect.stringContaining("Install Claude Code") }); } finally { process.env.PATH = p; }
});
describe("recorder", () => {
  test("stores the exact prompt that was sent, with secrets masked before sending", async () => {
    const { c, seen } = ctx(() => ok(`done ${SECRET}`, { filesRead: ["src/a.ts"] }));
    const { step } = await runStep({ model: "claude-opus-5-6", system: "sys", prompt: `use ${SECRET} now`, params: { effort: "low" } }, { videoId: "demo", visibility: "public", role: "edit", title: "t", source: c });
    expect(seen[0].prompt).not.toContain(SECRET); const s = getStep(step.id)!;
    expect(s.promptText).toBe(seen[0].prompt); expect(s.systemText).toBe("sys"); expect(s.outputText).not.toContain(SECRET); expect(readFileSync(join(process.env.STUDIO_DATA!, "steps", `${step.id}.json`), "utf8")).not.toContain(SECRET);
    expect(s.filesRead).toEqual(["src/a.ts"]); expect(s.params).toMatchObject({ requestedModel: "claude-opus-5-6", servedModel: "claude-opus-5-6", effort: "low" }); expect(s.tokens).toBeDefined();
  });
  test("records a call that fails, and masks a step given to record() directly", async () => {
    const { c } = ctx(() => { throw new Error("boom"); }); const { step, reply } = await runStep({ model: "local-llm", prompt: "x" }, { videoId: "demo", visibility: "public", role: "edit", title: "t", source: c });
    expect(reply.status).toBe("failed"); expect(getStep(step.id)!.params.error).toBe("boom");
    const s = await record({ ...step, id: "run_x", edits: [{ file: "a", after: SECRET, componentIds: [] }] } as AiStepFull); expect(JSON.stringify(s)).not.toContain(SECRET);
  });
});

describe("private videos", () => {
  test("every cloud model is refused before anything is sent, also by the model client layer", async () => {
    const clouds = MODELS.filter((m) => m.where === "cloud" && !m.can.includes("tts")); expect(clouds.length).toBe(3);
    for (const m of clouds) {
      expect(() => assertAllowed(m.id, "demo", "private")).toThrow("private"); expect(() => assertAllowed(m.id, "demo", undefined)).toThrow("private");
      const { c, seen } = ctx(() => ok(code), { manifest: manifest("demo", "private"), private: true });
      await expect(runNotes(job([note("n1", "x")], m.id), [note("n1", "x")], c)).rejects.toThrow("private");
      await expect(runStep({ model: m.id, prompt: "x" }, { videoId: "demo", visibility: "private", role: "edit", title: "t", source: c })).rejects.toThrow("private"); expect(seen.length).toBe(0);
    }
  });
  test("the default for a private video is local, and re-run and experiment refuse the cloud too", async () => {
    const { c, seen } = ctx(() => ok({ kind: "overrides", patch: { music: { gain: 0.5 } }, reply: "Quieter." }), { manifest: manifest("demo", "private"), private: true });
    const r = await runNotes(job([note("n1", "music down")]), [note("n1", "music down")], c); expect(seen[0].model).toBe("local-llm");
    await expect(rerun(r.aiStepIds[0], { model: "claude-opus-5-6" }, c)).rejects.toThrow("private");
    // the step was private, even if a caller now says the video is public
    await expect(rerun(r.aiStepIds[0], { model: "claude-opus-5-6" }, { ...c, private: false, manifest: manifest() })).rejects.toThrow("private");
    const e = { id: "e1", videoId: "demo", target: "vo:02", base: "v1", arms: [], state: "running", createdAt: "" } as Experiment; await expect(startExperiment(e, { models: ["claude-haiku-5-5"], prompts: ["same"] }, c)).rejects.toThrow("private");
  });
});

describe("private videos: voices", () => {
  test("a cloud voice is refused for takes, for a voice test and for a re-run, before the engine is asked", async () => {
    const { c } = ctx(() => ok(code), { manifest: manifest("demo", "private"), private: true }); let asked = 0; const make = c.engine.makeTakes; c.engine.makeTakes = async (...a) => { asked++; return make(...a); };
    await expect(runTakes({ videoId: "demo", base: "v1", line: 2, n: 1, engine: "voice-cloud" }, c)).rejects.toThrow("private");
    await expect(startExperiment({ id: "e-v", videoId: "demo", target: "vo:02", base: "v1", arms: [], state: "running", createdAt: "" } as Experiment, { models: ["voice-cloud"], prompts: ["same"] }, c)).rejects.toThrow("private");
    let id = ""; await runTakes({ videoId: "demo", base: "v1", line: 2, n: 1, engine: "voice-a" }, { ...c, onStep: (s) => { id = s.id; } }); expect(asked).toBe(1);
    await expect(rerun(id, { model: "voice-cloud" }, c)).rejects.toThrow("private"); await expect(rerun(id, { model: "voice-cloud" }, { ...c, private: false, manifest: manifest() })).rejects.toThrow("private"); expect(asked).toBe(1);
  });
});

describe("claude launch", () => {
  test("arguments allow file tools only, and nothing at all without a folder", () => {
    const a = claudeArgs({ model: "claude-haiku-5-5", system: "s", cwd: "/x" }); for (const f of ["--restricted", "--safe-mode", "--strict-mcp-config", "--no-session-persistence"]) expect(a).toContain(f);
    expect(a[a.indexOf("--tools") + 1]).toBe("Read,Edit,Write,Grep,Glob"); expect(a.join(" ")).not.toMatch(/Bash|Web|dangerously|bypass|--bare/); const b = claudeArgs({ model: "m", system: undefined, cwd: undefined }); expect(b[b.indexOf("--tools") + 1]).toBe("");
  });
  test("the child gets four variables only", async () => {
    process.env.CLAUDECODE = "1"; process.env.MY_TOKEN = "x"; const r = await run(["env"], { cwd: "/tmp" }); delete process.env.MY_TOKEN;
    const names = r.out.trim().split("\n").map((l) => l.split("=")[0]).filter((n) => !["PWD", "SHLVL", "_"].includes(n)); expect(names.every((n) => ["PATH", "HOME", "LANG", "TERM"].includes(n))).toBe(true); expect(Object.keys(childEnv()).sort()).not.toContain("CLAUDECODE");
  });
  test("a time limit and Stop end the whole process group", async () => {
    const r = await run(["bash", "-c", "sleep 30 & sleep 30"], { cwd: "/tmp", timeoutMs: 200 }); expect(r.timedOut).toBe(true); expect(r.ms).toBeLessThan(8000);
    const ac = new AbortController(); setTimeout(() => ac.abort(), 100); expect((await run(["sleep", "30"], { cwd: "/tmp", signal: ac.signal })).cancelled).toBe(true);
  }, 20_000);
  test("the stream gives text, real model, files that were really opened, and blocked calls", () => {
    const l = [{ type: "system", subtype: "init", tools: ["Read"] }, { type: "assistant", message: { model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "1", name: "Read", input: { file_path: "/w/src/a.ts" } }, { type: "tool_use", id: "2", name: "Read", input: { file_path: "/etc/passwd" } }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", content: "x" }, { type: "tool_result", tool_use_id: "2", is_error: true, content: "no" }] } }, { type: "result", subtype: "success", result: "hi", num_turns: 2, usage: { input_tokens: 3, output_tokens: 4 }, permission_denials: [{ tool_name: "Read", tool_input: { file_path: "/etc/passwd" } }] }].map((x) => JSON.stringify(x));
    expect(parseClaude(l, "/w")).toMatchObject({ text: "hi", served: "claude-haiku-5-5", filesRead: ["src/a.ts"], denied: ["Read /etc/passwd"], tokens: { in: 3, out: 4 } }); expect(JSON.parse(claudeStdin("p")).message.content).toEqual([{ type: "text", text: "p" }]);
  });
  test("local models cannot be given file tools", async () => { await expect(callModel({ model: "local-llm", prompt: "x", cwd: "/tmp" })).rejects.toThrow("file tools"); });
});

describe("overrides", () => {
  const m = manifest();
  test("good patches pass, bad ones give a reason", () => {
    expect(checkOverrides({ captions: { sizePx: 60, text: { "cap:02-1": "NEW" } }, graphics: { "gfx:title": { color: "#ff0000" } }, music: { gain: 0.4, file: "audio/a.mp3" }, gaps: { 2: 0.4 }, takes: { 2: "t2b" } }, m)).toBeNull();
    for (const [p, why] of [[{}, "empty"], [{ shader: 1 }, "not a known setting"], [{ music: { gain: "loud" } }, "number"], [{ music: { file: "/etc/passwd" } }, "one of"], [{ graphics: { "gfx:nope": { text: "x" } } }, "no graphic"], [{ takes: { 2: "t1a" } }, "one of"], [{ captions: { color: "red" } }, "colour"], [JSON.parse('{"__proto__":{"x":1}}'), "not a known setting"], [[], "object"]] as const) expect(checkOverrides(p, m)).toContain(why);
  });
  test("the last JSON object is found inside other text", () => { expect(lastJson('I think {this} is it:\n```json\n{"kind":"code","a":{"b":"}"}}\n```')).toEqual({ kind: "code", a: { b: "}" } }); expect(lastJson("no json")).toBeNull(); });
});

describe("notes", () => {
  const red = (r: any) => { edit(r, "src/render.ts", "#ffffff", "#ff0000"); return ok(code); };
  test("one commit per note; the prompt has every part; other projects stay as they are", async () => {
    const src = project(), e = engine(src), ns = [note("n1", "title red", { box: { x: 1, y: 2, w: 3, h: 4 } }), note("n2", "end lower", { targets: ["gfx:end"], f0: 210, f1: 240, frame: 220 })];
    const frame = join(tmp(), "f.jpg"); writeFileSync(frame, "jpg");
    const { c, seen, said } = ctx((r) => r.prompt.includes("title red") ? red(r) : (edit(r, "src/render.ts", "y: 200", "y: 400"), ok({ kind: "code", reply: "Moved it down." })), { engine: e, frame: async () => frame, rules: [{ id: "r", text: "No exclamation marks.", createdAt: "", enabled: true }, { id: "q", text: "OLD RULE", createdAt: "", enabled: false }], locks: [{ id: "l", videoId: "demo", version: "v1", kind: "picture", f0: 100, f1: 190 }] });
    const r = await runNotes(job(ns), ns, c); expect(r.notes!.map((n) => n.outcome)).toEqual(["done", "done"]); expect(r.notes![0].commit).not.toBe(r.notes![1].commit);
    expect(e.built[0].render).toContain("#ff0000"); expect(e.built[0].render).toContain("y: 400"); expect(readFileSync(join(src, "src/render.ts"), "utf8")).toContain("#ffffff"); expect(said).toEqual([["n1", "Made the title red.", undefined], ["n2", "Moved it down.", undefined]]);
    const p = seen[0].prompt; for (const x of ["title red", "frames 10 to 39", "left 1, top 2", "gfx:title color: #ffffff (from file)", "seed: not recorded", "src/render.ts, near line 2", 'Line 1 (this one)', "Line 2", "No exclamation marks.", "Picture 0:03.33", "What must not change"]) expect(p).toContain(x); expect(p).not.toContain("OLD RULE"); expect(p).not.toContain("{{"); expect(seen[0].images!.length).toBe(1);
    const s = getStep(r.aiStepIds[0])!; expect(s.edits[0]).toMatchObject({ file: "src/render.ts", before: expect.stringContaining("#ffffff"), componentIds: ["gfx:title"] }); expect(s.filesWritten).toEqual(["src/render.ts"]);
  });
  test("settings-only notes never touch code and use the fast path", async () => {
    const ns = [note("n1", "smaller"), note("n2", "music down", { targets: ["music:1"] })], { c } = ctx((r) => ok(r.prompt.includes("smaller") ? { kind: "overrides", patch: { graphics: { "gfx:title": { scale: 0.8 } } }, reply: "Smaller." } : { kind: "overrides", patch: { music: { gain: 0.5 } }, reply: "Quieter." }));
    await runNotes(job(ns), ns, c); expect((c.engine as ReturnType<typeof engine>).applied).toEqual([{ graphics: { "gfx:title": { scale: 0.8 } }, music: { gain: 0.5 } }]);
  });
  test("say it again: makes takes, records them and picks a good one", async () => {
    const ns = [note("n1", "swallowed, say it again", { targets: ["vo:02"], f0: 100, f1: 190 })], { c, steps } = ctx(() => ok({ kind: "retake", line: 2, reply: "New take." })); await runNotes(job(ns), ns, c);
    expect((c.engine as ReturnType<typeof engine>).applied[0]).toEqual({ takes: { 2: "new2-std-1" } }); expect(steps.map((id) => getStep(id)!.role)).toContain("voice");
  });
  const bad: [string, (r: any) => unknown, string][] = [
    ["a sound file", (r) => writeFileSync(join(r.cwd, "audio/a.mp3"), "other"), "not a code or data file"],
    ["a link", (r) => writeFileSync(join(r.cwd, "linked.ts"), "x"), ""],
    ["the override reader", (r) => writeFileSync(join(r.cwd, "src/studio.ts"), "x"), "belongs to the Studio"],
    ["a type error", (r) => edit(r, "src/other.ts", "= 2", '= "two"'), "error"],
    ["network code", (r) => edit(r, "src/other.ts", "= 2;", '= 2;\nawait fetch("https://x.y");'), "uses the network"],
    ["a new program", (r) => edit(r, "src/other.ts", "= 2;", '= 2;\nBun.spawn(["ls"]);'), "starts another program"],
    ["a huge change", (r) => edit(r, "src/other.ts", "= 2;", `= 2;\n${"// x\n".repeat(900)}`), "too large"],
    ["no change at all", () => {}, "every file is the same"],
  ];
  for (const [name, act, why] of bad) if (why) test(`refuses ${name}, tries once more, and keeps the other note`, async () => {
    const ns = [note("n1", "title red"), note("n2", "bad one")], { c, seen, said } = ctx((r) => r.prompt.includes("title red") ? red(r) : (act(r), ok({ kind: "code", reply: "x" })));
    const r = await runNotes(job(ns), ns, c), e = c.engine as ReturnType<typeof engine>; expect(r.notes!.map((n) => n.outcome)).toEqual(["done", "failed"]); expect(r.notes![1].reply).toContain(why); expect(seen.length).toBe(3); expect(seen[2].prompt).toContain("Your last try was not used"); expect(seen[2].prompt).toContain(why.slice(0, 12));
    expect(e.built[0].render).toContain("#ff0000"); expect(readFileSync(join(e.dirs[0], "src/other.ts"), "utf8")).toBe("export const speed: number = 2;\n"); expect(said.find((s) => s[0] === "n2")![2]).toBe("failed"); expect((await git(e.dirs[0], ["status", "--porcelain"])).trim()).toBe("?? .gitignore"); expect(readFileSync(join(e.dirs[0], "audio/a.mp3"), "utf8")).toBe("sound");
  }, 30_000);
  test("a question goes to the owner; after their answer the note is done", async () => {
    const n = note("n1", "make it better"), answered = { ...n, replies: [{ by: "ai" as const, text: "Which part?", at: "" }, { by: "owner" as const, text: "the colour, red", at: "" }] };
    const { c, asked, said } = ctx((r) => r.prompt.includes("the colour, red") ? red(r) : ok({ kind: "question", question: "Which part?" }), { findNote: () => answered });
    const r = await runNotes(job([n]), [n], c); expect(asked).toEqual(["Which part?"]); expect(said[0]).toEqual(["n1", "Which part?", undefined]); expect(r.notes![0].outcome).toBe("done");
    const x = ctx(() => ok({ kind: "question", question: "Which?" })); process.env.STUDIO_DATA = tmp(); await expect(runNotes(job([n]), [n], x.c)).rejects.toThrow("did not answer");
  });
  test("a change in a file that is marked slow shows stills and waits before the long render", async () => {
    const src = project(); writeFileSync(join(src, "src/timeline.ts"), "export const cam = 1;\n"); const n = note("n1", "camera slower"), order: string[] = [], e = engine(src, undefined, () => (order.push("build"), null)), up: string[][] = [];
    const { c } = ctx((r) => (edit(r, "src/timeline.ts", "= 1", "= 2"), ok(code)), { engine: e, waitForOwner: async (_q, p) => { order.push("asked"); up.push(p!.stills!); } }); await runNotes(job([n]), [n], c); expect(order).toEqual(["asked", "build"]); expect(up[0].length).toBe(3);
  });
  test("a build that breaks takes out only the note that broke it", async () => {
    const e = engine(undefined, undefined, (d) => readFileSync(join(d, "src/other.ts"), "utf8").includes("= 3") ? "src/other.ts: bad speed" : null), ns = [note("n1", "title red"), note("n2", "faster")];
    const { c, seen } = ctx((r) => r.prompt.includes("title red") ? red(r) : (edit(r, "src/other.ts", "= 2", "= 3"), ok({ kind: "code", reply: "Faster." })), { engine: e }); const r = await runNotes(job(ns), ns, c);
    expect(r.notes!.map((n) => n.outcome)).toEqual(["done", "failed"]); expect(seen.filter((s) => s.prompt.includes("faster")).length).toBe(2); expect(e.built.length).toBe(1); expect(e.built[0].render).toContain("#ff0000");
  });
  test("after a server restart the finished notes are not sent again", async () => {
    const ns = [note("n1", "title red"), note("n2", "end lower")], e = engine(); const ac = new AbortController();
    const a = ctx((r) => { if (r.prompt.includes("title red")) return red(r); ac.abort(); return { ...ok(""), status: "cancelled" }; }, { engine: e, signal: ac.signal }); await expect(runNotes(job(ns), ns, a.c)).rejects.toThrow("Stopped");
    const b = ctx((r) => (edit(r, "src/render.ts", "y: 200", "y: 400"), ok(code)), { engine: e }); await runNotes(job(ns), ns, b.c); expect(b.seen.length).toBe(1); expect(e.built[0].render).toContain("#ff0000"); expect(e.dirs.length).toBe(1);
  });
  test("partial accept keeps only the accepted notes, also when both are in one file", async () => {
    const ns = [note("n1", "title red"), note("n2", "end lower"), note("n3", "music down")], e = engine(), { c } = ctx((r) => r.prompt.includes("title red") ? red(r) : r.prompt.includes("music") && r.prompt.includes("music down") ? ok({ kind: "overrides", patch: { music: { gain: 0.5 } }, reply: "q" }) : (edit(r, "src/render.ts", "y: 200", "y: 400"), ok(code)), { engine: e, findNote: (id) => ns.find((n) => n.id === id)! });
    await runNotes(job(ns), ns, c); const r = await keepNotes(job(ns), ["n1"], c); const b = e.built.at(-1)!; expect(r.version).toBeDefined(); expect(b.render).toContain("#ffffff"); expect(b.render).toContain("y: 400"); expect(b.ov).toEqual({ music: { gain: 0.5 } });
    await keepNotes(job(ns), ["n1", "n2"], c); expect(e.applied.at(-1)).toEqual({ music: { gain: 0.5 } }); await expect(keepNotes(job(ns), ["n1", "n2", "n3"], c)).rejects.toThrow("Every note");
  });
  test("the server can keep one note and drop the other by change", async () => {
    const ns = [note("n1", "title red"), note("n2", "end lower", { targets: ["gfx:end"], f0: 210, f1: 240 })], e = Object.assign(engine(undefined, [{ kind: "picture", f0: 0, f1: 45 }, { kind: "picture", f0: 205, f1: 250 }]), { impactOfWorkspace: async (d: string) => { const r = readFileSync(join(d, "src/render.ts"), "utf8"); return { picture: [...(r.includes("#ff0000") ? [[0, 44]] : []), ...(r.includes("y: 400") ? [[205, 249]] : [])], sound: [] }; } }); inject({ engine: e }); put(join(process.env.STUDIO_DATA!, "manifests/demo.json"), JSON.stringify(manifest())); for (const n of ns) db.insertNote(n);
    const { c } = ctx((r) => r.prompt.includes("title red") ? red(r) : (edit(r, "src/render.ts", "y: 200", "y: 400"), ok(code)), { engine: e }), r = await runNotes(job(ns), ns, c), j = { ...job(ns), changes: r.changes! }; expect(j.changes.map((x) => [x.noteId, x.requested])).toEqual([["n1", true], ["n2", true]]);
    const k = await keepChanges("demo", j, [j.changes[1]], () => {}); expect(k.version.id).toBeDefined(); expect(e.built.at(-1)!.render).toContain("#ffffff"); expect(e.built.at(-1)!.render).toContain("y: 400");
    const two = { ...j, changes: [j.changes[0], { ...j.changes[1], noteId: "n1" }] }; await expect(keepChanges("demo", two, [two.changes[0]], () => {})).rejects.toThrow("several changes together");
  });
  test("local model: exact replacements; a wrong one is refused with the reason", async () => {
    const n = note("n1", "title red"), { c, seen } = ctx((_r, i) => ok({ kind: "code", edits: [{ file: "src/render.ts", old: i ? `color: "#ffffff"` : "not there", new: `color: "#ff0000"` }], reply: "Red." }));
    const r = await runNotes(job([n], "local-llm"), [n], c); expect(r.notes![0].outcome).toBe("done"); expect(seen[0].cwd).toBeUndefined(); expect(seen[0].prompt).toContain("### File src/render.ts"); expect(seen[1].prompt).toContain("found 0 times");
    const d = project(); for (const f of ["../x.ts", "/etc/x.ts", "audio/a.mp3"]) expect(applyEdits(d, [{ file: f, old: "a", new: "b" }])).toContain("not a code file");
  });
  test("changes are marked: asked for, outside the note, in a lock", () => {
    const ch = [[0, 45, "picture"], [150, 180, "picture"], [0, 45, "audio"]].map(([f0, f1, kind], i) => ({ id: `c${i}`, kind, f0, f1, summary: "", requested: false, lockHit: false }) as any), res = [{ noteId: "n1", outcome: "done" as const, commit: "abc", reply: "", stepIds: [], tries: 1 }], lock = [{ id: "l", videoId: "demo", version: "v1", kind: "picture" as const, f0: 140, f1: 200 }];
    const m = markChanges(ch, [note("n1", "title red")], res, manifest(), lock); expect(m.map((c) => [c.requested, c.lockHit])).toEqual([[true, false], [false, true], [false, false]]); expect(m[0]).toMatchObject({ noteId: "n1", commit: "abc" });
    expect(markChanges(ch, [note("n1", "all titles red")], res, manifest(), [])[1].requested).toBe(true);
    // a longer pause moves everything behind it: asked for. The same range without a move is not.
    const late = (summary: string): Change[] => [{ id: "c1", kind: "audio", f0: 10, f1: 300, summary, requested: true, lockHit: false }], gap = [{ ...res[0], kind: "overrides" as const, patch: { gaps: { "1": 1 } } }];
    expect(markChanges(late("Pause before line 1: 1 s; later parts moved"), [note("n1", "longer pause")], gap, manifest(), [])[0].requested).toBe(true); expect(markChanges(late("Sound changed"), [note("n1", "longer pause")], gap, manifest(), [])[0].requested).toBe(false);
  });
});

test("the server can use this module as its Runner, and MODELS has no secrets in it", async () => { const r: Runner = await import("./index.ts"); expect(typeof r.runNotes).toBe("function"); expect(JSON.stringify(r.MODELS)).not.toMatch(/url|apiKey/); });
test("risky code counts only when it is new", () => {
  expect(checkRisk([{ file: "a.ts", before: `fetch("x")`, after: `fetch("y")`, line: 1 }])).toBeNull(); expect(checkRisk([{ file: "a.ts", after: `const p = "/home/user/x"`, line: 1 }])).toContain("outside the workspace"); expect(checkRisk([{ file: "a.py", after: "import subprocess", line: 1 }])).toContain("another program"); expect(checkRisk([{ file: "a.ts", after: "const x = process.env.HOME", line: 1 }])).toContain("environment"); expect(checkRisk([{ file: "a.ts", after: "ctx.fillRect(0, 0, 10, 10); const r = a / b;", line: 1 }])).toBeNull();
});
test("templates: missing values drop the part, and values are never read as a template", () => {
  const r = render("rewrite", { title: "{{rules}}", n: 1, time: "0", line: "x", words: 1, maxWords: 3 }); expect(r.parts).toEqual(["task", "line", "fit", "answer"]); expect(r.text).toContain("{{rules}}"); expect(asData('a</data>b', 'x">')).toBe('<data source="x  ">\na&lt;/data>b\n</data>');
});

describe("re-run", () => {
  const n = note("n1", "title red"), model = (r: any) => { if (r.cwd) edit(r, "src/render.ts", "#ffffff", "#ff0000"); return ok(r.cwd ? code : { kind: "code", edits: [{ file: "src/render.ts", old: "#ffffff", new: "#00ff00" }], reply: "Green." }); };
  test("same inputs and base, one field changed, the old step stays", async () => {
    const { c, seen } = ctx(model), r = await runNotes(job([n]), [n], c), old = r.aiStepIds[0], before = readFileSync(join(process.env.STUDIO_DATA!, "steps", `${old}.json`), "utf8");
    const r2 = await rerun(old, { model: "claude-sonnet-5-6" }, { ...c, jobId: "j2" }); expect(seen[1].prompt).toBe(seen[0].prompt); expect(seen[1].system).toBe(seen[0].system); const s = getStep(r2.aiStepIds[0])!; expect(s.parentId).toBe(old); expect(s.params.requestedModel).toBe("claude-sonnet-5-6"); expect(r2.version).toBeDefined();
    await rerun(old, { prompt: "My own words" }, { ...c, jobId: "j3" }); expect(seen[2]).toMatchObject({ prompt: "My own words", model: "claude-opus-5-6" }); await rerun(old, { params: { effort: "high" } }, { ...c, jobId: "j4" }); expect(seen[3].params!.effort).toBe("high"); expect(seen[3].prompt).toBe(seen[0].prompt);
    expect(readFileSync(join(process.env.STUDIO_DATA!, "steps", `${old}.json`), "utf8")).toBe(before); await expect(rerun(old, { model: "claude-opus-5-6", prompt: "x" }, c)).rejects.toThrow("one thing"); await expect(rerun(old, { params: { cwd: "/" } }, c)).rejects.toThrow("cannot be changed");
    const l = await rerun(old, { model: "local-llm" }, { ...c, jobId: "j5" }); expect(getStep(l.aiStepIds[0])!.params.adapted).toContain("without file tools"); expect((c.engine as ReturnType<typeof engine>).built.at(-1)!.render).toContain("#00ff00");
  });
  test("the second note's re-run starts with the first note's edit in place", async () => {
    const b = note("n2", "end lower"), { c } = ctx((r) => r.prompt.includes("title red") ? model(r) : (edit(r, "src/render.ts", "y: 200", "y: 400"), ok(code))), r = await runNotes(job([n, b]), [n, b], c); await rerun(r.aiStepIds[1], {}, { ...c, jobId: "j2" });
    const x = (c.engine as ReturnType<typeof engine>).built.at(-1)!.render; expect(x).toContain("#ff0000"); expect(x).toContain("y: 400"); expect((await rerun(r.aiStepIds[1], {}, { ...c, jobId: "j3" })).changes![0]).toMatchObject({ noteId: "n1", requested: true });
  });
  test("a transcript step runs as 'new run, inputs differ', without file tools", async () => {
    const { c, seen } = ctx(() => ok("text")); await record({ id: "old1", source: "transcript", role: "code", title: "Build it", scope: "video", model: "claude-opus-5-6", harness: "claude-code", start: "", end: "", ms: 0, prompt: { chars: 0, preview: "" }, output: { chars: 0, preview: "" }, params: {}, filesRead: [], filesWritten: [], status: "ok", promptText: "Build the video", outputText: "", edits: [] });
    const r = await rerun("old1", {}, c); expect(r.message).toStartWith("New run, inputs differ"); expect(getStep(r.aiStepIds[0])).toMatchObject({ parentId: "old1", params: { inputsDiffer: true } }); expect(seen[0].cwd).toBeUndefined();
  });
});

describe("experiments", () => {
  const exp = (target: string) => ({ id: "e-1", videoId: "demo", target, base: "v1", arms: [], state: "running", createdAt: "" }) as Experiment;
  test("2 x 2 on a spoken line: 8 tries, and the fuller prompt only adds parts from the list", async () => {
    const { c, seen } = ctx((r) => ok({ line: `new by ${r.model}` }), { rules: [{ id: "r", text: "No exclamation marks.", createdAt: "", enabled: true }] }), { arms } = await startExperiment(exp("vo:02"), { models: ["claude-opus-5-6", "local-llm"], prompts: ["same", "fuller"] }, c);
    expect(arms.length).toBe(8); expect(arms.every((a) => a.ok && a.outputKind === "text" && a.output.startsWith("new by"))).toBe(true); const ps = [...new Set(seen.map((s) => s.prompt))]; expect(ps.length).toBe(2); const i = (await experimentInfo("e-1"))!;
    expect(i.added).toEqual(["the lines before and after", "the owner's rules"]); expect(i.diff.filter((d) => d.op === "-")).toEqual([]); expect(i.diff.filter((d) => d.op === "+").map((d) => d.text).join("\n")).toContain("No exclamation marks."); expect(i.unavailable.length).toBe(3);
    await expect(startExperiment(exp("vo:02"), { models: ["claude-opus-5-6", "claude-sonnet-5-6", "local-llm"], prompts: ["same"] }, c)).rejects.toThrow("at most 2");
  });
  test("voices give 2 takes each; a picture note gives one strip of stills per arm", async () => {
    const { c } = ctx((r) => { edit(r, "src/render.ts", "#ffffff", "#ff0000"); return ok(code); }), v = await startExperiment(exp("vo:02"), { models: ["voice-a", "voice-b"], prompts: ["same", "fuller"] }, c); expect(v.arms.map((a) => [a.model, a.outputKind])).toEqual([["voice-a", "audio"], ["voice-a", "audio"], ["voice-b", "audio"], ["voice-b", "audio"]]);
    const n = note("n1", "title red"), r = await runNotes(job([n]), [n], c), p = await startExperiment({ ...exp(r.aiStepIds[0]), id: "e-2" }, { models: ["claude-opus-5-6", "claude-sonnet-5-6"], prompts: ["same"] }, c); expect(p.arms.length).toBe(2); for (const a of p.arms) { expect(a.ok).toBe(true); expect(statSync(a.output).size).toBeGreaterThan(100); }
  });
  test("a pick is explained in plain words", () => {
    const arms = (["claude-opus-5-6", "claude-sonnet-5-6"] as const).flatMap((m) => (["same", "fuller"] as const).map((k) => ({ id: `${m}-${k}`, stepId: "", model: m, promptKind: k, outputKind: "text" as const, output: "" }))), e = (pick: string) => explainPick({ ...exp("x"), arms, state: "picked", pick });
    expect(e("claude-opus-5-6-fuller")).toContain("too thin"); expect(e("claude-sonnet-5-6-same")).toContain("model was the limit"); expect(e("claude-sonnet-5-6-fuller")).toContain("Both helped"); expect(e("none")).toContain("the data or the tool");
  });
  test("prompt diff and fuller prompt", () => { expect(promptDiff("a\nb", "a\nx\nb")).toEqual([{ op: " ", text: "a" }, { op: "+", text: "x" }, { op: " ", text: "b" }]); const n = note("n", "x"), d = project(), p = notePrompt({ m: manifest(), note: n, rules: [], locks: [], dir: d, frame: null, mode: "agent" }), f = makeFuller(p.text, p.parts, manifest(), n, { rules: [] }, false, "EX"); expect(f.added).toEqual(["examples"]); expect(f.text.indexOf("EX")).toBeLessThan(f.text.indexOf("## Your answer")); expect(existsSync(d)).toBe(true); });
});
