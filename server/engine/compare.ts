/** Which frames differ between two versions. Exact with the build's own hashes; else both files are decoded and compared in small blocks, with a tolerance for the encoder. */
import type { ProjectFile, Timeline } from "./project.ts";

export type Range = [number, number]; // half-open
/** Frames → ranges. Gaps of up to `gap` frames are closed, so one change is one row on the screen. */
export function ranges(changed: (f: number) => boolean, n: number, gap = 6): Range[] {
  const out: Range[] = []; for (let f = 0; f < n; f++) if (changed(f)) { const l = out.at(-1); if (l && f - l[1] <= gap) l[1] = f + 1; else out.push([f, f + 1]); } return out;
}
async function* chunks(cmd: string[], size: number, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  const p = Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe" }), err = new Response(p.stderr).text(); const stop = () => p.kill(); signal?.addEventListener("abort", stop, { once: true });
  try {
    let buf = new Uint8Array(size), at = 0;
    for await (const c of p.stdout as any as AsyncIterable<Uint8Array>) for (let i = 0; i < c.length;) { const k = Math.min(size - at, c.length - i); buf.set(c.subarray(i, i + k), at); at += k; i += k; if (at === size) { yield buf; buf = new Uint8Array(size); at = 0; } }
    if (signal?.aborted) throw Object.assign(new Error("Stopped."), { name: "AbortError" }); if (await p.exited) throw new Error(`ffmpeg could not read a video: ${(await err).slice(0, 300)}`); if (at) yield buf;
  } finally { signal?.removeEventListener("abort", stop); if (p.exitCode === null) p.kill(); }
}
/** Read both streams in step. True = that chunk differs. A chunk that only one of them has counts as different. */
async function pairs(a: AsyncGenerator<Uint8Array>, b: AsyncGenerator<Uint8Array>, differs: (x: Uint8Array, y: Uint8Array) => boolean): Promise<boolean[]> {
  const out: boolean[] = [];
  try { for (;;) { const [x, y] = await Promise.all([a.next(), b.next()]); if (x.done && y.done) return out; out.push(x.done || y.done ? true : differs(x.value as Uint8Array, y.value as Uint8Array)); } } finally { await Promise.all([a.return(undefined), b.return(undefined)]); }
}
const RATE = 16_000;
export async function compareFiles(a: { file: string; t: Timeline }, b: { file: string; t: Timeline }, tol: ProjectFile["compare"], signal?: AbortSignal): Promise<{ picture: Range[]; sound: Range[] }> {
  const n = Math.max(a.t.frames, b.t.frames);
  const byHash = (x?: string[], y?: string[]) => (x && y ? ranges((f) => x[f] !== y[f], n) : null);
  let picture = byHash(a.t.frameHashes, b.t.frameHashes), sound = byHash(a.t.soundHashes, b.t.soundHashes);
  if (!picture) {
    if (a.t.w !== b.t.w || a.t.h !== b.t.h || a.t.fps !== b.t.fps) picture = [[0, n]];
    else {
      const w = Math.max(8, Math.round(a.t.w / 8)), h = Math.max(8, Math.round(a.t.h / 8));
      const read = (f: string) => chunks(["ffmpeg", "-nostdin", "-v", "error", "-i", f, "-an", "-vf", `scale=${w}:${h}:flags=area,format=rgb24`, "-f", "rawvideo", "-"], w * h * 3, signal);
      const d = await pairs(read(a.file), read(b.file), (x, y) => { for (let i = 0; i < x.length; i++) if (Math.abs(x[i] - y[i]) > tol.picture) return true; return false; });
      picture = ranges((f) => d[f] ?? f >= Math.min(a.t.frames, b.t.frames), n);
    }
  }
  if (!sound) {
    const has = (f: string) => Bun.spawnSync(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", f]).stdout.toString().trim() !== "", ha = has(a.file), hb = has(b.file);
    if (!ha && !hb) sound = []; else if (ha !== hb) sound = [[0, n]];
    else {
      const per = Math.round(RATE / a.t.fps), read = (f: string) => chunks(["ffmpeg", "-nostdin", "-v", "error", "-i", f, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"], per * 2, signal);
      const d = await pairs(read(a.file), read(b.file), (x, y) => { const p = new Int16Array(x.buffer, x.byteOffset, per), q = new Int16Array(y.buffer, y.byteOffset, per); let s = 0; for (let i = 0; i < per; i++) s += ((p[i] - q[i]) / 32768) ** 2; return Math.sqrt(s / per) > tol.sound; });
      const len = Math.min(a.t.frames, b.t.frames); sound = ranges((f) => (f < len ? (d[f] ?? false) : a.t.frames !== b.t.frames), n);
    }
  }
  return { picture, sound };
}
