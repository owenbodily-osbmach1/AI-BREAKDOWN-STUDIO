// Makes the demo's sound files once: bun src/assets.ts. All of it is synthetic, so there is no licence to check.
import path from "node:path";
import { root, S } from "./script.ts";
import { speak } from "./voice.ts";
import { RATE, writeWav } from "./wav.ts";
for (const l of S.lines) writeWav(path.join(root, `voice/line-${l.n}.wav`), speak(l.text, l.n));
const x = new Float32Array(RATE * 16), chords = [[220, 277.2, 329.6], [196, 246.9, 293.7], [174.6, 220, 261.6], [196, 246.9, 329.6]];
for (let i = 0; i < x.length; i++) { const t = i / RATE, c = chords[Math.floor(t / 2) % 4], u = (t % 2) / 2; x[i] = c.reduce((s, hz) => s + Math.sin(2 * Math.PI * hz * t), 0) * 0.12 * Math.min(1, u * 12) * (1 - u * 0.6); }
writeWav(path.join(root, "audio/music.wav"), x);
