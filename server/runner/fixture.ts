// Test helpers: a tiny video project, a fake engine and a fake model. No real model is called.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Change, Component, Job, Note, Overrides, VideoManifest } from "../../shared/types.ts";
import type { Engine, ModelCaller, ModelReply, ModelRequest, RunnerCtx } from "./types.ts";

/** Each test file calls `afterAll(cleanTmp)`. STUDIO_TEST_TMP: another place for the temp folders. */
const TMP_ROOT = process.env.STUDIO_TEST_TMP ?? tmpdir(), made: string[] = [];
export const tmp = (p = "studio-runner-") => { mkdirSync(TMP_ROOT, { recursive: true }); const d = mkdtempSync(join(TMP_ROOT, p)); made.push(d); return d; };
export const cleanTmp = () => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); };
const how = <T>(v: T) => ({ v, how: "file" as const });
const comp = (id: string, kind: Component["kind"], track: Component["track"], f0: number, f1: number, o: Partial<Component> = {}): Component => ({ id, kind, track, label: id, f0, f1, props: {}, files: [], stepIds: [], controls: [], ...o });
export function manifest(id = "demo", visibility: "public" | "private" = "public"): VideoManifest {
  const code = (line: number) => [{ path: `src/render.ts`, line, endLine: line, role: "code" as const }];
  return { schema: 1, id, title: "Demo", visibility, editable: true, fps: 30, w: 720, h: 1280, frames: 300, state: "final", openIssues: [],
    versions: [{ id: "v1", n: 1, label: "v1", file: "x.mp4", parent: null, createdAt: "", current: true, imported: true, frames: 300 }],
    script: [1, 2, 3].map((n) => ({ n, spoken: `This is spoken line ${n}.`, f0: (n - 1) * 100, f1: n * 100 - 10, wav: `${n}.wav`, words: [], takes: [{ id: `t${n}a`, file: `${n}a.wav`, chosen: true }, { id: `t${n}b`, file: `${n}b.wav`, chosen: false }] })),
    components: [comp("gfx:title", "graphic", "text", 0, 60, { text: "HELLO", props: { color: how("#ffffff"), size: how(40), seed: { v: null, how: "missing" } }, files: code(2) }), comp("gfx:end", "graphic", "text", 200, 300, { text: "BYE", files: code(6) }),
      comp("cap:02-1", "caption", "captions", 100, 130, { text: "THIS IS", line: 2 }), ...[1, 2, 3].map((n) => comp(`vo:0${n}`, "voice", "voice", (n - 1) * 100, n * 100 - 10, { line: n, text: `This is spoken line ${n}.` })),
      comp("music:1", "music", "music", 0, 300, { props: { gain: how(0.8) }, files: [{ path: "audio/a.mp3", role: "media" }] })],
    recipe: [], facts: [], steps: [], ingestedAt: "", warnings: [] };
}
export function note(id: string, text: string, o: Partial<Note> = {}): Note { return { id, videoId: "demo", version: "v1", f0: 10, f1: 40, frame: 20, targets: ["gfx:title"], text, tags: [], verdict: "fix", status: "queued", replies: [], createdAt: "", updatedAt: "", ...o }; }
export const job = (notes: Note[], model?: string): Job => ({ id: "j-test", videoId: "demo", kind: "notes", state: "working", base: "v1", noteIds: notes.map((n) => n.id), model, steps: [], log: [], aiStepIds: [], changes: [], createdAt: "", updatedAt: "" });

export const RENDER = `export const title = {\n  color: "#ffffff", size: 40,\n};\nexport const middle = 1;\nexport const end = {\n  text: "BYE", y: 200,\n};\n`;
export function project() {
  const d = tmp(); mkdirSync(join(d, "src")); mkdirSync(join(d, "audio")); writeFileSync(join(d, "src/render.ts"), RENDER); writeFileSync(join(d, "src/other.ts"), `export const speed: number = 2;\n`); writeFileSync(join(d, "audio/a.mp3"), "sound");
  writeFileSync(join(d, "overrides.json"), "{}\n"); writeFileSync(join(d, "src/studio.ts"), "export const OV = {};\n"); writeFileSync(join(d, ".gitignore"), "audio\nlinked.ts\n"); return d;
}
export interface FakeEngine extends Engine { built: { dir: string; render: string; ov: Overrides }[]; applied: Overrides[]; dirs: string[]; shared: string }
export function engine(src = project(), changes: Omit<Change, "id" | "summary" | "requested" | "lockHit">[] = [{ kind: "picture", f0: 0, f1: 45 }], failBuild?: (dir: string) => string | null): FakeEngine {
  const shared = join(tmp(), "shared.ts"); writeFileSync(shared, "export const live = 1;\n");
  const out = () => ({ version: { id: `v${e.built.length + e.applied.length + 1}`, n: 2, label: "", file: "", parent: "v1", createdAt: "", current: false, imported: false, frames: 300 }, changes: changes.map((c, i) => ({ id: `c${i}`, summary: "", requested: false, lockHit: false, ...c })) });
  const e: FakeEngine = { isSlow: (_v, _b, f) => f.endsWith("timeline.ts"), built: [], applied: [], dirs: [], shared,
    workspace: async (_v, _b, id) => { const d = join(tmp(), id); cpSync(src, d, { recursive: true }); symlinkSync(shared, join(d, "linked.ts")); e.dirs.push(d); return { dir: d }; },
    buildFrom: async (dir) => { const f = failBuild?.(dir); if (f) throw new Error(f); e.built.push({ dir, render: readFileSync(join(dir, "src/render.ts"), "utf8"), ov: JSON.parse(readFileSync(join(dir, "overrides.json"), "utf8")) }); return out(); },
    applyOverrides: async (_v, _b, ov) => { e.applied.push(ov); return out(); },
    makeTakes: async (_v, _b, line, n, o) => Array.from({ length: n }, (_, i) => ({ id: `new${line}-${o.engine ?? "std"}-${i}`, file: `/x/${line}-${o.engine ?? "std"}-${i}.wav`, engine: o.engine ?? "voice-a", seed: i, chosen: false, ok: i > 0 })),
    stills: async (dir, fr) => { const f = fr.map((n) => join(dir, `still${n}.jpg`)); for (const x of f) if (!existsSync(x)) await Bun.spawn(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=72x128", "-frames:v", "1", x]).exited; return f; },
    impact: async () => ({ composeFrames: [], renderFrames: [], estS: 1, lengthDeltaFrames: 0, locksHit: [], needsOwner: null }), timeline: async () => manifest() } as FakeEngine;
  return e;
}
export const ok = (text: unknown, o: Partial<ModelReply> = {}): ModelReply => ({ text: typeof text === "string" ? text : JSON.stringify(text), served: "fake", status: "ok", ms: 1, harness: "fake", tokens: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 }, ...o });
/** A fake model: one function per note text. It may write files in req.cwd, like the real agent. */
export function ctx(call: (req: ModelRequest, n: number) => ModelReply | Promise<ModelReply>, o: Partial<RunnerCtx> = {}) {
  const seen: ModelRequest[] = [], said: [string, string | undefined, string | undefined][] = [], asked: string[] = [], logs: string[] = [], steps: string[] = [];
  const caller: ModelCaller = async (r) => { seen.push(r); const x = await call(r, seen.length - 1); return { ...x, served: x.served === "fake" ? r.model : x.served }; };
  const c: RunnerCtx = { jobId: "j-test", videoId: "demo", base: "v1", private: false, signal: new AbortController().signal, on: () => {}, confirmed: false, frame: async () => null, note: (id, p) => { said.push([id, p.reply, p.status]); }, onStep: (s) => { steps.push(s.id); }, log: (l) => { logs.push(l); }, update: () => {}, waitForOwner: async (q) => { asked.push(q); }, rules: [], locks: [], manifest: manifest(), engine: engine(), findNote: () => null, call: caller, ...o };
  return { c, seen, said, asked, logs, steps };
}
export const edit = (r: ModelRequest, f: string, a: string, b: string) => { const p = join(r.cwd!, f), t = readFileSync(p, "utf8"); if (!t.includes(a)) throw new Error(`fixture: ${a} not in ${f}`); writeFileSync(p, t.replace(a, b)); };
