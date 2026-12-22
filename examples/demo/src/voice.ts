// The demo "voice": one soft tone per syllable. It needs no model and no account. Replace speak() with your own text-to-speech.
// The Studio calls: bun src/voice.ts --line 2 --n 3 --text "..." --out out/takes     → takes.json plus the sound files
import fs from "node:fs";
import path from "node:path";
import { RATE, writeWav } from "./wav.ts";
export function speak(text: string, seed: number): Float32Array {
  let r = seed * 7919 + 17; const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff), out: number[] = [], base = 170 + (seed % 5) * 14;
  for (const w of text.toLowerCase().split(/\s+/)) {
    for (let k = 0, n = Math.max(1, (w.match(/[aeiouy]+/g) ?? []).length); k < n; k++) { const len = Math.round(RATE * (0.13 + rnd() * 0.05)), hz = base * (1 + rnd() * 0.25); for (let i = 0; i < len; i++) { const u = i / len, p = (2 * Math.PI * hz * i) / RATE; out.push(0.28 * Math.sin(Math.PI * u) ** 0.6 * (Math.sin(p) + 0.4 * Math.sin(2 * p) + 0.2 * Math.sin(3 * p))); } }
    for (let i = 0; i < RATE * (/[.,]$/.test(w) ? 0.12 : 0.04); i++) out.push(0);
  }
  return Float32Array.from(out);
}
if (import.meta.main) {
  const a = process.argv, opt = (k: string) => { const i = a.indexOf(`--${k}`); return i > 0 ? a[i + 1] : undefined; }, out = opt("out")!, text = opt("text")!, n = Number(opt("n") ?? 3);
  const list = Array.from({ length: n }, (_, i) => { const seed = 100 + i * 37 + (Date.now() % 1000), x = speak(text, seed), file = `take-${i + 1}.wav`; writeWav(path.join(out, file), x); console.log(`studio: take ${i + 1} of ${n}`); return { file, engine: opt("engine") ?? "demo-voice", seed, ok: true, lenS: x.length / RATE }; });
  fs.writeFileSync(path.join(out, "takes.json"), JSON.stringify(list, null, 1));
}
