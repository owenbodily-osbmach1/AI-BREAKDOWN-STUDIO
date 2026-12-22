// 16 bit mono WAV, and any other sound through ffmpeg.
import fs from "node:fs";
export const RATE = 24_000;
export function writeWav(file: string, x: Float32Array) {
  const b = Buffer.alloc(44 + x.length * 2); b.write("RIFF", 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x[i])) * 32767), 44 + i * 2); fs.writeFileSync(file, b);
}
const cache = new Map<string, { data: Float32Array; seconds: number }>();
export function readWav(file: string) {
  const hit = cache.get(file); if (hit) return hit;
  const p = Bun.spawnSync(["ffmpeg", "-nostdin", "-v", "error", "-i", file, "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"]); if (p.exitCode) throw new Error(`${file}: ${p.stderr}`);
  const raw = new Int16Array(p.stdout.buffer.slice(p.stdout.byteOffset, p.stdout.byteOffset + (p.stdout.byteLength & ~1))), r = { data: Float32Array.from(raw, (v) => v / 32768), seconds: raw.length / RATE }; cache.set(file, r); return r;
}
