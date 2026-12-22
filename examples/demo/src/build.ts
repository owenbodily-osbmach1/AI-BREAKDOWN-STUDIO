// bun src/build.ts                               the whole video → out/final.mp4 and out/timeline.json
// bun src/build.ts --plan                        only out/timeline.json, with the hash of every frame (no encoding)
// bun src/build.ts --stills 0,45 --out <dir>     single frames as <dir>/<frame>.jpg
import fs from "node:fs";
import path from "node:path";
import { cv, draw } from "./draw.ts";
import { captions, FPS, FRAMES, H, lines, music, pages, root, shots, titles, W } from "./timeline.ts";
import { RATE, readWav, writeWav } from "./wav.ts";
const a = process.argv, opt = (k: string) => { const i = a.indexOf(`--${k}`); return i > 0 ? a[i + 1] ?? "" : undefined; }, out = path.join(root, "out"); fs.mkdirSync(out, { recursive: true });

if (opt("stills") !== undefined) { const dir = path.resolve(root, opt("out")!); fs.mkdirSync(dir, { recursive: true }); for (const n of opt("stills")!.split(",").map(Number)) { draw(Math.min(FRAMES - 1, n)); fs.writeFileSync(path.join(dir, `${n}.jpg`), await cv.encode("jpeg", 90)); } process.exit(0); }

// ---- sound: the voice, and the music that gets quieter under it
const mix = new Float32Array(Math.round((FRAMES / FPS) * RATE)), duck = new Float32Array(mix.length).fill(1);
for (const l of lines) { const v = readWav(path.join(root, l.wav)).data, at = Math.round(l.a * RATE); for (let i = 0; i < v.length && at + i < mix.length; i++) mix[at + i] += v[i]; duck.fill(0.45, at, at + v.length); }
const song = readWav(path.resolve(root, music.file)).data, from = Math.round(music.startS * RATE); let g = 1;
for (let i = 0; i < mix.length; i++) { g += (duck[i] - g) * 0.0004; mix[i] += (song[(from + i) % song.length] ?? 0) * music.gain * g * Math.min(1, (mix.length - i) / RATE); }
const hash = (b: Uint8Array) => Bun.hash(b).toString(36), per = RATE / FPS, soundHashes = Array.from({ length: FRAMES }, (_, n) => hash(new Uint8Array(mix.buffer, Math.round(n * per) * 4, Math.max(0, Math.min(mix.length, Math.round((n + 1) * per)) - Math.round(n * per)) * 4)));

// ---- picture
const plan = a.includes("--plan"), frameHashes: string[] = []; let ff: ReturnType<typeof start> | null = null;
function start() { writeWav(path.join(out, "mix.wav"), mix); return Bun.spawn(["ffmpeg", "-nostdin", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-r", String(FPS), "-i", "pipe:0", "-i", path.join(out, "mix.wav"), "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-shortest", "-movflags", "+faststart", path.join(out, "final.mp4")], { stdin: "pipe", stderr: "inherit" }); }
if (!plan) ff = start();
for (let n = 0; n < FRAMES; n++) { const px = draw(n), b = new Uint8Array(px.buffer, px.byteOffset, px.byteLength); frameHashes.push(hash(b)); if (ff) { ff.stdin.write(b.slice()); await ff.stdin.flush(); } if (n % 60 === 0) console.log(`studio: frame ${n} of ${FRAMES}`); }
if (ff) { await ff.stdin.end(); if (await ff.exited) throw new Error("ffmpeg failed"); }

// ---- the timeline: every part that can be clicked, with the file and line that makes it
const src = (f: string, find: string) => { const i = fs.readFileSync(path.join(root, f), "utf8").split("\n").findIndex((l) => l.includes(find)); return { path: f, role: "code", ...(i >= 0 ? { line: i + 1 } : {}) }; };
const data = (n: number) => ({ ...src("data/script.json", `"n": ${n},`), role: "data" });
/** The settings of a shot, read from the code that draws it, so they stay right after an edit. */
const shotProps = (s: (typeof shots)[number]) => { const at = src("src/draw.ts", `  ${s.name}(u)`), line = fs.readFileSync(path.join(root, "src/draw.ts"), "utf8").split("\n")[(at.line ?? 0) - 1] ?? "", [, top, bottom] = line.match(/back\("(#\w+)", "(#\w+)"\)/) ?? []; return { spokenLine: lines.find((l) => l.shot === s.name)!.n, lengthS: Math.round(((s.f1 - s.f0) / FPS) * 100) / 100, ...(top ? { background: { v: `${top} to ${bottom}`, how: "file", src: at } } : {}), drawnWith: "canvas code, one picture per frame" }; };
const timeline = {
  fps: FPS, w: W, h: H, frames: FRAMES, frameHashes, soundHashes,
  script: lines.map((l) => ({ n: l.n, spoken: l.text, f0: Math.round(l.a * FPS), f1: Math.round(l.b * FPS), wav: l.wav, words: l.words, takes: [...(l.take === `line${l.n}` ? [] : [{ id: `line${l.n}`, file: `voice/line-${l.n}.wav`, engine: "demo-voice", seed: l.n, chosen: false }]), { id: l.take, file: l.wav, engine: "demo-voice", ...(l.take === `line${l.n}` ? { seed: l.n } : {}), chosen: true }] })),
  components: [
    ...shots.map((s) => ({ id: s.id, kind: "shot", label: `Shot: ${s.name}`, f0: s.f0, f1: s.f1, props: shotProps(s), files: [src("src/draw.ts", `  ${s.name}(u)`)], stepIds: ["picture"] })),
    ...titles.map((t) => ({ id: t.id, kind: "graphic", label: `Title: ${t.text}`, text: t.text, f0: t.f0, f1: t.f1, props: { color: t.color, scale: t.scale, dx: t.dx, dy: t.dy }, files: [data(Number(t.id.split("-")[1])), src("src/draw.ts", "const t = on(titles")], stepIds: ["picture"] })),
    ...pages.map((p) => ({ id: p.id, kind: "caption", label: p.text, text: p.text, line: p.line, f0: p.f0, f1: p.f1, props: { font: captions.font, sizePx: captions.sizePx, color: captions.color, keyColor: captions.keyColor, y: captions.y, animation: captions.animation }, files: [src("data/script.json", '"captions"'), src("src/draw.ts", "const p = on(pages")], stepIds: ["picture"] })),
    ...lines.map((l) => ({ id: `vo:${String(l.n).padStart(2, "0")}`, kind: "voice", label: `Line ${l.n}`, text: l.text, line: l.n, f0: Math.round(l.a * FPS), f1: Math.round(l.b * FPS), props: { engine: "demo-voice", gapBeforeS: l.gapS }, files: [data(l.n), { path: l.wav, role: "media" }], stepIds: ["script"] })),
    { id: "music:1", kind: "music", label: "Synthetic chords", f0: 0, f1: FRAMES, props: { gain: music.gain, startS: music.startS, licence: "made by src/assets.ts" }, files: [src("data/script.json", '"music"'), { path: music.file, role: "media" }] },
  ],
  recipe: [{ key: "hook", label: "Hook", value: lines[0].text }, { key: "voice", label: "Voice", value: "One tone per syllable (src/voice.ts)" }, { key: "font", label: "Font", value: captions.font }, { key: "render", label: "Render", value: "Canvas frames into ffmpeg (src/build.ts)" }],
  facts: [],
};
fs.writeFileSync(path.join(out, "timeline.json"), JSON.stringify(timeline)); console.log(plan ? "PLAN OK" : `BUILD OK ${FRAMES} frames`);
