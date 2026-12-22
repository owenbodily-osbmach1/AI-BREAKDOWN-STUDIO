/** Test fixture: a temp data folder, a numbered test video, and fake engine and runner modules. `bun testkit.ts <dir>` runs a server for the restart test. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AiStepFull, Component, Impact, Version, VideoManifest } from "../shared/types.ts";
import type { Engine, Runner } from "./modules.ts";

export const FRAMES = 150, W = 540, H = 960, BITS = 8;
const run = (cmd: string[]) => { const r = Bun.spawnSync(cmd, { stderr: "pipe" }); if (r.exitCode) throw new Error(r.stderr.toString()); return r.stdout; };
/** Each frame shows its own number as 8 black or white columns. Default x264 settings: long GOP and B-frames, like the real finals. */
export function makeVideo(file: string) {
  run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", `color=black:s=${W}x${H}:r=30:d=${FRAMES / 30},format=yuv420p,geq=lum='if(mod(floor(N/pow(2\\,floor(X*${BITS}/W)))\\,2)\\,235\\,16)':cb=128:cr=128`, "-f", "lavfi", "-i", `sine=440:d=${FRAMES / 30}`, "-c:v", "libx264", "-c:a", "aac", "-shortest", file]);
}
export function readNumber(jpg: string): number { const px = run(["ffmpeg", "-nostdin", "-v", "error", "-i", jpg, "-vf", `scale=${BITS}:1:flags=area,format=gray`, "-f", "rawvideo", "-"]); let n = 0; for (let i = 0; i < BITS; i++) if (px[i] > 128) n += 2 ** i; return n; }

const comp = (id: string, f0: number, f1: number, src: string): Component => ({ id, kind: "graphic", track: "text", label: `Label of ${id}`, f0, f1, text: "Hello", props: { font: { v: "Inter Bold", how: "file", src: { path: src, line: 2 } }, seed: { v: null, how: "missing" } }, files: [{ path: src, line: 2, endLine: 3, role: "code" }], stepIds: [], controls: ["text"] });
export function makeData(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-test-")), src = path.join(dir, "src"); fs.mkdirSync(src); fs.mkdirSync(path.join(dir, "manifests")); fs.mkdirSync(path.join(dir, "steps"));
  const final = path.join(src, "final.mp4"), code = path.join(src, "plan.ts"), wav = path.join(src, "01.wav"), link = path.join(src, "evil.ts"); makeVideo(final);
  fs.writeFileSync(code, "// plan\nconst size = 84;\nexport { size };\n"); run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=300:d=1", wav]); fs.symlinkSync("/etc/passwd", link); fs.writeFileSync(path.join(src, "notlisted.ts"), "private\n");
  const v = (id: string, n: number, current: boolean, parent: string | null): Version => ({ id, n, label: id, file: final, parent, createdAt: "2026-12-16T00:00:00Z", current, imported: true, frames: FRAMES });
  const step: AiStepFull = { id: "s1", source: "transcript", role: "code", title: "t", scope: "video", model: "claude-x", harness: "h", start: "2026-12-16T00:00:00Z", end: "2026-12-16T00:00:01Z", ms: 1, prompt: { chars: 1, preview: "p" }, output: { chars: 1, preview: "o" }, params: {}, filesRead: ["/etc/hostname", link], filesWritten: [], status: "ok", promptText: "full prompt", outputText: "out", edits: [] };
  fs.writeFileSync(path.join(dir, "steps/s1.json"), JSON.stringify(step)); const { promptText, outputText, edits, ...summary } = step;
  const base: VideoManifest = { schema: 1, id: "vid", title: "Test video", visibility: "public", editable: true, fps: 30, w: W, h: H, frames: FRAMES, state: "done", openIssues: [], versions: [v("v1", 1, false, null), v("v2", 2, true, "v1")],
    script: [{ n: 1, spoken: "Hello there", f0: 0, f1: 60, wav, words: [], takes: [] }], components: [comp("gfx:a", 30, 60, code), comp("gfx:b", 90, 120, code)], recipe: [], facts: [], steps: [summary], ingestedAt: "2026-12-16T00:00:00Z", warnings: [] };
  fs.writeFileSync(path.join(dir, "manifests/vid.json"), JSON.stringify(base)); fs.writeFileSync(path.join(dir, "manifests/other.json"), JSON.stringify({ ...base, id: "other" })); fs.writeFileSync(path.join(dir, "manifests/secret.json"), JSON.stringify({ ...base, id: "secret", visibility: "private" }));
  return dir;
}

/** Set by a test before it starts a job. `hang`: run a shell with a child of its own and ignore the signal, like a stuck render. */
export const fake = { hang: false, shift: 0, delay: 0, boom: "", log: [] as string[], n: 2, maxPerVideo: 0, busy: new Map<string, number>() };
const impactOf = (): Impact => ({ composeFrames: [[30, 60]], renderFrames: [], estS: 5, lengthDeltaFrames: fake.shift, locksHit: [], needsOwner: null });
const hang = async () => { const p = Bun.spawn(["bash", "-c", "trap '' TERM; sleep 987 & sleep 987"], { stdout: "ignore" }); await p.exited; };
const built = (videoId: string, base: string, noteIds: string[] = []) => ({ version: { id: `v${++fake.n}`, n: fake.n, label: "Edit", file: path.join(process.env.STUDIO_DATA!, "src/final.mp4"), parent: base, createdAt: new Date().toISOString(), current: false, imported: false, frames: FRAMES } as Version,
  changes: (noteIds.length ? noteIds : [undefined]).map((noteId, i) => ({ id: `c${i}`, noteId, kind: "picture" as const, f0: 30, f1: 60, summary: "changed", requested: true, lockHit: false })) });
async function work(videoId: string) { const b = (fake.busy.get(videoId) ?? 0) + 1; fake.busy.set(videoId, b); fake.maxPerVideo = Math.max(fake.maxPerVideo, b); try { if (fake.hang) await hang(); if (fake.delay) await Bun.sleep(fake.delay); if (fake.boom) throw new Error(fake.boom); } finally { fake.busy.set(videoId, b - 1); } }
export const engine: Partial<Engine> = {
  impact: async () => impactOf(),
  applyOverrides: async (id, base, _ov, on) => { on("Compose", "0/30"); await work(id); on("Compose", "30/30"); on("Mix"); return built(id, base); },
  makeTakes: async (_i, _b, line, n, _o, on) => { on("Speak"); return Array.from({ length: n }, (_, i) => ({ id: `t${line}-${i}`, file: path.join(process.env.STUDIO_DATA!, "src/01.wav"), chosen: false, seed: i })); },
  workspace: async () => ({ dir: "/tmp" }), buildFrom: async (_d, id, base) => built(id, base),
  timeline: async (id) => { const m = JSON.parse(fs.readFileSync(path.join(process.env.STUDIO_DATA!, "manifests", `${id}.json`), "utf8")) as VideoManifest; return { script: m.script, frames: FRAMES, components: m.components.map((c) => ({ ...c, f0: c.f0 + 10, f1: c.f1 + 10 })) }; },
};
export const runner: Partial<Runner> = {
  MODELS: [{ id: "cloudy", label: "Cloudy", where: "cloud", can: ["code", "text"] }, { id: "boxy", label: "Boxy", where: "local", can: ["code", "text"] }, { id: "cloud-voice", label: "Cloud voice", where: "cloud", can: ["tts"] }, { id: "box-voice", label: "Box voice", where: "local", can: ["tts"] }],
  runNotes: async (job, notes, ctx) => { ctx.on("Plan"); ctx.log(`model ${job.model}; replies ${notes.flatMap((n) => n.replies.map((r) => r.text)).join("|")}`); if (notes.some((n) => n.text.includes("picture"))) await ctx.waitForOwner("Is this right?", { stills: [path.join(process.env.STUDIO_DATA!, "media/vid/v2/poster.jpg")] }); await work(ctx.videoId); for (const n of notes) ctx.note(n.id, { reply: "Done" }); return built(ctx.videoId, ctx.base, notes.map((n) => n.id)); },
  rerun: async (_s, _c, ctx) => { ctx.on("Run"); return { aiStepIds: ["s1"] }; },
  startExperiment: async (e, o) => ({ arms: o.models.flatMap((m) => o.prompts.map((p) => ({ id: `${m}-${p}`, stepId: "s1", model: m, promptKind: p, outputKind: "text" as const, output: `answer for ${e.target}` }))) }),
};
if (import.meta.main) {
  process.env.STUDIO_DATA = process.argv[2]; fake.hang = process.argv.includes("--hang"); fake.n = 50;
  const { startServer } = await import("./server.ts"); const s = await startServer({ port: 0, modules: { engine, runner }, buildMedia: false }); console.log(`PORT ${s.port}`);
  process.on("SIGTERM", () => void s.stop().then(() => process.exit(0)));
}
