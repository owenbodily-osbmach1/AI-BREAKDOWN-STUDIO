// The generic engine on a tiny project (ffmpeg only), and on a project that breaks the contract. The demo project has its own test below when its packages are installed.
import { afterAll, beforeAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ranges } from "./compare.ts";
import { readProject, readTimeline } from "./project.ts";
import { fill } from "./run.ts";
import { boardFrom, loadRecipe } from "../made.ts";
import { commitCode } from "../runner/git.ts";
import * as E from "./index.ts";

const root = fs.mkdtempSync(path.join(process.env.STUDIO_TEST_TMP ?? os.tmpdir(), "studio-engine-")), src = path.join(root, "tiny"), quiet = () => {}; let before: string | undefined;
const BUILD = `import fs from "node:fs";
const ov = JSON.parse(fs.readFileSync("overrides.json", "utf8")), color = ov.graphics?.["gfx:box"]?.color ?? "#ff0000", gain = ov.music?.gain ?? 0.5;
const r = Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=160x160:r=30:d=2", "-f", "lavfi", "-i", "sine=440:d=2", "-vf", "drawbox=x=40:y=40:w=60:h=60:t=fill:color=" + color.replace("#", "0x") + ":enable='between(n,20,39)'", "-af", "volume=" + gain, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "out/final.mp4"]);
if (r.exitCode) throw new Error(String(r.stderr));
fs.writeFileSync("out/timeline.json", JSON.stringify({ fps: 30, w: 160, h: 160, frames: 60, script: [], components: [{ id: "gfx:box", kind: "graphic", text: "BOX", f0: 20, f1: 40, props: { color }, files: ["build.ts"] }, { id: "music:1", kind: "music", f0: 0, f1: 60, props: { gain } }] }));
`;
beforeAll(async () => {
  before = process.env.STUDIO_DATA; process.env.STUDIO_DATA = path.join(root, "data"); fs.mkdirSync(path.join(src, "big"), { recursive: true });
  fs.writeFileSync(path.join(src, "studio.json"), JSON.stringify({ schema: 1, id: "tiny", title: "Tiny", commands: { build: ["bun", "build.ts"] }, link: ["big"] }));
  fs.writeFileSync(path.join(src, "build.ts"), BUILD); fs.writeFileSync(path.join(src, "big/a.bin"), "x"); fs.writeFileSync(path.join(src, ".env"), "KEY=1");
  await E.importProject(src, quiet);
});
afterAll(() => { if (before === undefined) delete process.env.STUDIO_DATA; else process.env.STUDIO_DATA = before; fs.rmSync(root, { recursive: true, force: true }); });

test("import: a private video by default, a kept source, linked big folders, no .env", () => {
  const m = JSON.parse(fs.readFileSync(path.join(root, "data/manifests/tiny.json"), "utf8")); expect(m).toMatchObject({ visibility: "private", frames: 60, versions: [{ id: "v1", current: true }] }); expect(m.components[0]).toMatchObject({ track: "text", controls: ["text", "graphicStyle"], props: { color: { v: "#ff0000", how: "file" } } });
  const tree = path.join(root, "data/videos/tiny/tree/v1"); expect(fs.existsSync(path.join(tree, ".env"))).toBe(false); expect(fs.lstatSync(path.join(tree, "big")).isSymbolicLink()).toBe(true); expect(m.components[0].files[0].path).toBe(path.join(tree, "build.ts"));
});
test("a setting changes only its own frames, found without hashes", async () => {
  const r = await E.applyOverrides("tiny", "v1", { graphics: { "gfx:box": { color: "#00ff00" } } }, quiet); expect(r.changes.map((c) => [c.kind, c.f0, c.f1])).toEqual([["picture", 20, 40]]); expect(r.changes[0].summary).toContain("BOX");
  const s = await E.applyOverrides("tiny", r.version.id, { music: { gain: 0.1 } }, quiet); expect(s.changes.map((c) => c.kind)).toEqual(["audio"]); // the green box stays: settings build on the version before
  expect(await E.impact("tiny", "v1", { graphics: { "gfx:box": { color: "#00ff00" } } })).toMatchObject({ composeFrames: [[20, 40]], lengthDeltaFrames: 0 });
}, 60_000);
test("without a plan the reach is unknown, so the runner asks about every lock", async () => { const { dir } = await E.workspace("tiny", "v1", "j1"); await expect(E.impactOfWorkspace(dir, "tiny", "v1")).rejects.toThrow("plan"); });
test.skipIf(process.platform !== "linux" || process.env.STUDIO_NO_SANDBOX === "1")("a build cannot write outside its folder and has no network; a failed build leaves no version", async () => {
  const bad = path.join(root, "escaped.txt"), run = async (name: string, code: string) => { const { dir } = await E.workspace("tiny", "v1", name); fs.writeFileSync(path.join(dir, "build.ts"), code); return E.buildFrom(dir, "tiny", "v1", quiet); };
  const list = () => fs.readdirSync(path.join(root, "data/videos/tiny/versions")).length, n = list();
  await expect(run("j2", `require("fs").writeFileSync(${JSON.stringify(bad)}, "x")`)).rejects.toThrow(); expect(fs.existsSync(bad)).toBe(false);
  // a port that really listens: the build must not reach it (Bun names the kernel's refusal ECONNREFUSED, so the server is asked, not the error)
  let hits = 0; const srv = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open(s) { hits++; s.end("hi"); }, data() {} } });
  const net = `await new Promise((ok) => { const s = require("net").connect(${srv.port}, "127.0.0.1"); s.on("error", () => { console.error("NO NET"); process.exit(3); }); s.on("data", () => { console.error("REACHED"); process.exit(4); }); })`;
  await expect(run("j3", net)).rejects.toThrow("NO NET"); expect(hits).toBe(0);
  const open = await E.workspace("tiny", "v1", "j4"), sj = JSON.parse(fs.readFileSync(path.join(open.dir, "studio.json"), "utf8")); fs.writeFileSync(path.join(open.dir, "studio.json"), JSON.stringify({ ...sj, sandbox: { network: true } })); fs.writeFileSync(path.join(open.dir, "build.ts"), net);
  await expect(E.buildFrom(open.dir, "tiny", "v1", quiet)).rejects.toThrow("REACHED"); srv.stop(true); expect(list()).toBe(n);
});
test("import keeps where things came from: step ids on the board, files of a step, and a note for what is missing", async () => {
  const d = path.join(root, "prov"); fs.cpSync(src, d, { recursive: true }); fs.writeFileSync(path.join(d, "studio.json"), JSON.stringify({ schema: 1, id: "prov", visibility: "public", commands: { build: ["bun", "build.ts"] }, link: ["big"] }));
  fs.writeFileSync(path.join(d, "build.ts"), BUILD.replace('files: ["build.ts"]', 'files: ["build.ts"], stepIds: ["code", "nope"]')); fs.writeFileSync(path.join(d, "ai-steps.json"), JSON.stringify([{ id: "code", title: "Wrote the build", filesWritten: ["build.ts"] }]));
  fs.writeFileSync(path.join(d, "studio-board.json"), JSON.stringify({ schema: 1, videoId: "prov", nodes: [{ id: "proc:build", layer: "process", kind: "code", title: "Build", what: "x", files: [{ path: "build.ts", role: "code" }] }, { id: "proc:other", layer: "process", kind: "code", title: "Other", what: "x", stepIds: ["code"] }, { id: "proc:full", layer: "process", kind: "code", title: "Full id", what: "x", stepIds: ["prov-code"] }], edges: [] }));
  const m = await E.importProject(d, quiet), { recipe } = loadRecipe("prov"), b = boardFrom(m, recipe, { thumb: () => undefined, fileUrl: () => undefined, plain: () => null }), of = (id: string) => b.nodes.find((n) => n.id === id)!.stepIds;
  expect(of("proc:build")).toEqual(["prov-code"]); expect(of("proc:other")).toEqual(["prov-code"]); expect(of("proc:full")).toEqual(["prov-code"]); expect(m.warnings.length).toBe(2); expect(m.warnings.join()).toContain("Wrote the build"); expect(m.warnings.join()).toContain("nope");
});
test("voice takes of a private video: only a local voice, also when the project has network", async () => {
  const d = path.join(root, "voice"), project = (network: boolean, visibility: string) => { fs.cpSync(src, d, { recursive: true }); fs.writeFileSync(path.join(d, "studio.json"), JSON.stringify({ schema: 1, id: "voice", visibility, commands: { build: ["bun", "build.ts"], takes: ["bun", "takes.ts", "--engine", "{engine}"] }, link: ["big"], sandbox: { network } })); };
  fs.mkdirSync(d); fs.writeFileSync(path.join(d, "takes.ts"), 'import fs from "node:fs"; fs.writeFileSync("out/takes/a.wav", "x"); fs.writeFileSync("out/takes/takes.json", JSON.stringify([{ file: "a.wav", engine: process.argv[3] ?? "own" }]));');
  const take = async (v: string, engine?: string) => (await E.makeTakes("voice", v, 1, 1, { text: "Words", engine }, quiet))[0].engine;
  project(false, "private"); await E.importProject(d, quiet); expect(await take("v1")).toBe("own"); expect(await take("v1", "voice-b")).toBe("voice-b"); for (const e of ["voice-cloud", "not-listed"]) await expect(take("v1", e)).rejects.toThrow("private");
  project(true, "private"); await E.importProject(d, quiet); expect(await take("v2")).toBe("voice-a"); await expect(take("v2", "voice-cloud")).rejects.toThrow("private");
  project(true, "public"); await E.importProject(d, quiet); expect(await take("v3", "voice-cloud")).toBe("voice-cloud");
});
test("a build that plants a program in the git settings of its copy cannot make the Studio run it", async () => {
  const hit = path.join(root, "filter-ran"), { dir } = await E.workspace("tiny", "v1", "j5");
  fs.writeFileSync(path.join(dir, "build.ts"), `const fs = require("fs"); fs.appendFileSync(".git/config", '[filter "x"]\\n\\tclean = touch ${hit}; cat\\n'); fs.writeFileSync(".gitattributes", "* filter=x\\n"); fs.writeFileSync("new.json", "{}"); process.exit(1);`);
  await expect(E.buildFrom(dir, "tiny", "v1", quiet)).rejects.toThrow("failed"); expect(fs.readFileSync(path.join(dir, ".git/config"), "utf8")).toContain("filter");
  await expect(commitCode(dir, "after")).rejects.toThrow(".git folder"); expect(fs.existsSync(hit)).toBe(false);
});
test("a project that breaks the contract gets a plain reason", () => {
  const d = path.join(root, "bad"); fs.mkdirSync(d); const put = (o: object) => fs.writeFileSync(path.join(d, "studio.json"), JSON.stringify(o));
  put({ schema: 1, id: "Bad Id" }); expect(() => readProject(d)).toThrow('"id"'); put({ schema: 1, id: "x", commands: {} }); expect(() => readProject(d)).toThrow("commands.build"); put({ schema: 1, id: "x", commands: { build: ["a"] }, link: ["../up"] }); expect(() => readProject(d)).toThrow("inside the project");
  const t = path.join(d, "t.json"); fs.writeFileSync(t, JSON.stringify({ fps: 30, w: 1, h: 1, frames: 10, components: [{ id: "a", kind: "graphic", f0: 5, f1: 5 }] })); expect(() => readTimeline(t, d)).toThrow("f1 after f0");
});
test("placeholders and ranges", () => { expect(fill(["x", "--engine", "{engine}", "--n={n}"], { n: 2 })).toEqual(["x", "--n=2"]); const s = new Set([1, 2, 5, 30]); expect(ranges((f) => s.has(f), 40)).toEqual([[1, 6], [30, 31]]); });

const demo = path.resolve(import.meta.dir, "../../examples/demo");
test.skipIf(!fs.existsSync(path.join(demo, "node_modules")))("the demo: exact impact, a new voice take, stills", async () => {
  const m = await E.importProject(demo, quiet); expect(m.steps.map((s) => s.id)).toEqual(["demo-script", "demo-picture"]); expect(m.components.find((c) => c.id === "shot:idea")!.stepIds).toEqual(["demo-picture"]);
  const i = await E.impact("demo", "v1", { captions: { text: { "cap:01-1": "OTHER" } } }), c = m.components.find((x) => x.id === "cap:01-1")!; expect(i.composeFrames).toEqual([[c.f0, c.f1]]);
  const [t] = await E.makeTakes("demo", "v1", 2, 1, {}, quiet); expect(t.id).toMatch(/^t\d+-(\d+)-/); const r = await E.applyOverrides("demo", "v1", { takes: { 2: t.id } }, quiet); expect(r.changes.some((x) => x.kind === "audio")).toBe(true); expect((await E.timeline("demo", r.version.id)).script[1].takes.find((x) => x.chosen)!.id).toBe(t.id);
  // through the server: after an accepted change every part still leads to its step and that step's prompt
  const { startServer } = await import("../server.ts"), { inject } = await import("../modules.ts"), s = await startServer({ port: 0, modules: { engine: E }, buildMedia: false });
  try {
    const H = { authorization: `Bearer ${fs.readFileSync(path.join(process.env.STUDIO_DATA!, "token"), "utf8").trim()}` }, api = async (u: string, body?: object) => { const r = await fetch(`http://127.0.0.1:${s.port}/api${u}`, { headers: H, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) }); expect([u, r.status]).toEqual([u, 200]); return r.json() as any; };
    const first = await api("/videos/demo"), j = await api("/videos/demo/edit", { overrides: { captions: { text: { "cap:01-1": "OTHER" } } }, confirm: true }); let x = j; while (!["ready", "failed"].includes(x.state)) { await Bun.sleep(100); x = await api(`/jobs/${j.id}`); } expect(x.error).toBeUndefined();
    await api(`/jobs/${j.id}/decide`, { all: true, accept: true }); const now = await api("/videos/demo"); expect(now.versions.find((v: any) => v.current).id).toBe(x.result);
    const steps = (m: any) => Object.fromEntries(m.components.map((q: any) => [q.id, q.stepIds])); expect(steps(now)).toEqual(steps(first)); const used = new Set<string>(now.components.flatMap((q: any) => q.stepIds)); expect(used.size).toBeGreaterThan(0);
    for (const id of used) expect((await api(`/steps/${id}`)).promptText.length).toBeGreaterThan(0); expect((await api("/videos/demo/made")).nodes.find((n: any) => n.id === "shot:idea").stepIds).toEqual(["demo-picture"]);
  } finally { await s.stop(); inject({ engine: undefined }); }
  const { dir } = await E.workspace("demo", "v1", "j9"); expect((await E.stills(dir, [3])).map((f) => fs.statSync(f).size > 1000)).toEqual([true]);
}, 60_000);
