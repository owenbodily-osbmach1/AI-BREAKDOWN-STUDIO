/**
 * media — $DATA/media/<video>/<version>/: a snapshot of the final, a seek-friendly proxy, poster, waveform peaks and exact frames.
 * Built in the background with `nice ffmpeg`, two at a time. A request for a missing file waits for its build.
 */
import fs from "node:fs";
import path from "node:path";
import type { Note } from "../shared/types.ts";
import { emit } from "./events.ts";
import { currentOf, getVersion, realInside, videoIds } from "./manifest.ts";
import { untracked } from "./proc.ts";
import { DATA, HttpError, safeId, writeAtomic } from "./util.ts";

export const MEDIA_FILES = ["final.mp4", "proxy.mp4", "poster.jpg", "peaks.json"] as const;
type MediaFile = (typeof MEDIA_FILES)[number];
interface Meta { src: string; size: number; mtimeMs: number; frames: number; fps: string; w: number; h: number; audio: string | null }

let free = 2; const waiting: (() => void)[] = [], children = new Set<ReturnType<typeof Bun.spawn>>(); let closing = false;
async function slot<T>(fn: () => Promise<T>): Promise<T> { if (free > 0) free--; else await new Promise<void>((r) => waiting.push(r)); try { return await fn(); } finally { const n = waiting.shift(); if (n) n(); else free++; } }
async function exec(cmd: string[]): Promise<Buffer> {
  if (closing) throw new Error("the server is stopping");
  const p = untracked(() => Bun.spawn(["nice", "-n", "10", ...cmd], { stdin: "ignore", stdout: "pipe", stderr: "pipe" })); children.add(p);
  const [out, err, code] = await Promise.all([new Response(p.stdout).arrayBuffer(), new Response(p.stderr).text(), p.exited]); children.delete(p);
  if (code) throw new Error(`${cmd[0]} failed (${code}): ${err.trim().slice(-400)}`);
  return Buffer.from(out);
}
const ff = (...a: string[]) => exec(["ffmpeg", "-nostdin", "-v", "error", "-y", ...a]);
export function stopMedia() { closing = true; for (const c of children) c.kill(); }
export function openMedia() { closing = false; }

async function probe(f: string): Promise<Omit<Meta, "src" | "size" | "mtimeMs">> {
  const j = JSON.parse((await exec(["ffprobe", "-v", "error", "-count_packets", "-show_entries", "stream=codec_type,codec_name,width,height,r_frame_rate,nb_read_packets", "-of", "json", f])).toString());
  const v = j.streams.find((s: any) => s.codec_type === "video"), a = j.streams.find((s: any) => s.codec_type === "audio"); if (!v) throw new Error("no video stream");
  return { frames: Number(v.nb_read_packets), fps: v.r_frame_rate, w: v.width, h: v.height, audio: a?.codec_name ?? null };
}
const dirOf = (id: string, v: string) => path.join(DATA(), "media", safeId(id, "video"), safeId(v, "version"));
const flying = new Map<string, Promise<any>>(); // one build per file at a time
const once = <T>(key: string, fn: () => Promise<T>): Promise<T> => { const f = flying.get(key); if (f) return f; const p = fn().finally(() => flying.delete(key)); flying.set(key, p); return p; };

/** Copy the final into the media folder, so a project that writes over its own file cannot change what a version shows here while it is open. A changed source rebuilds everything. */
export const snapshot = (id: string, version: string): Promise<{ dir: string; meta: Meta }> => once(`${DATA()}|${id}|${version}|snap`, async () => {
  const v = getVersion(id, version), dir = dirOf(id, v.id), mf = path.join(dir, "meta.json"), src = realInside(v.file);
  let meta: Meta | null = null; try { meta = JSON.parse(fs.readFileSync(mf, "utf8")); } catch { /* first build */ }
  if (!src) { if (meta && fs.existsSync(path.join(dir, "final.mp4"))) return { dir, meta }; throw new HttpError(404, "the final file of this version is missing"); }
  const st = fs.statSync(src); if (meta && meta.src === src && meta.size === st.size && meta.mtimeMs === st.mtimeMs) return { dir, meta };
  return slot(async () => {
    fs.mkdirSync(dir, { recursive: true }); const tmp = path.join(dir, "final.tmp.mp4"); await fs.promises.copyFile(src, tmp);
    const after = fs.statSync(src); if (after.size !== st.size || after.mtimeMs !== st.mtimeMs) throw new HttpError(503, "the final file is being written now; try again");
    const m: Meta = { src, size: st.size, mtimeMs: st.mtimeMs, ...(await probe(tmp)) };
    fs.rmSync(mf, { force: true }); fs.rmSync(path.join(dir, "frames"), { recursive: true, force: true }); for (const f of MEDIA_FILES) fs.rmSync(path.join(dir, f), { force: true });
    fs.renameSync(tmp, path.join(dir, "final.mp4")); writeAtomic(mf, JSON.stringify(m)); return { dir, meta: m };
  });
});
const SMALL = "scale='if(gt(iw,ih),-2,540)':'if(gt(iw,ih),540,-2)'"; // the short side is 540, also for a wide video
async function make(id: string, version: string, file: MediaFile): Promise<string> {
  const { dir, meta } = await snapshot(id, version), out = path.join(dir, file), final = path.join(dir, "final.mp4");
  if (fs.existsSync(out)) return out;
  return once(out, () => slot(async () => {
    const tmp = path.join(dir, file.replace(".", ".tmp."));
    if (file === "poster.jpg") await ff("-ss", String(Math.min(1, meta.frames / rate(meta) / 2)), "-i", final, "-frames:v", "1", "-vf", SMALL, "-q:v", "4", tmp);
    else if (file === "peaks.json") fs.writeFileSync(tmp, JSON.stringify(meta.audio ? peaks(await ff("-i", final, "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-")) : { rate: 100, peaks: [] }));
    else {
      await ff("-i", final, "-map", "0:v:0", "-map", "0:a:0?", "-vf", SMALL, "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-g", "15", "-keyint_min", "15", "-sc_threshold", "0", "-bf", "0", "-pix_fmt", "yuv420p", "-fps_mode", "passthrough", "-threads", "6",
        ...(meta.audio === "aac" ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "160k"]), "-movflags", "+faststart", tmp);
      const p = await probe(tmp); if (p.frames !== meta.frames || p.fps !== meta.fps) throw new Error(`the proxy does not match the final: ${p.frames} frames at ${p.fps}, expected ${meta.frames} at ${meta.fps}`);
    }
    fs.renameSync(tmp, out); return out;
  }));
}
const rate = (m: Meta) => { const [a, b] = m.fps.split("/").map(Number); return a / (b || 1); };
/** 100 values per second, each the loudest sample of its 10 ms, 0..1 */
function peaks(pcm: Buffer) { const out: number[] = [], n = 80; for (let i = 0; i + 1 < pcm.length; i += n * 2) { let m = 0; for (let k = i; k < Math.min(i + n * 2, pcm.length - 1); k += 2) m = Math.max(m, Math.abs(pcm.readInt16LE(k))); out.push(Math.round((m / 32768) * 1000) / 1000); } return { rate: 100, peaks: out }; }

export async function mediaFile(id: string, version: string, file: string): Promise<string> {
  if (!(MEDIA_FILES as readonly string[]).includes(file)) throw new HttpError(404, "no such media file");
  return file === "final.mp4" ? path.join((await snapshot(id, version)).dir, "final.mp4") : make(id, version, file as MediaFile);
}
export async function buildAll(id: string, version: string) {
  for (const f of ["poster.jpg", "peaks.json", "proxy.mp4"]) { if (closing) return; await mediaFile(id, version, f); }
  emit("video", id, { version, media: "ready" });
}
/** At start: the current version of each video first, then nothing else (older versions are built when asked for). */
export async function buildCurrent() { for (const id of videoIds()) { if (closing) return; try { await buildAll(id, currentOf(id).id); } catch (e: any) { if (!closing) console.error(`media ${id}: ${e.message}`); } } }

/** Frame n of the final as a JPEG. Seeks to half a frame before n: ffmpeg drops every frame with an earlier timestamp, so the first one left is n. */
export async function frameJpg(id: string, version: string, n: number, box?: Note["box"]): Promise<string> {
  const { dir, meta } = await snapshot(id, version); if (!Number.isInteger(n) || n < 0 || n >= meta.frames) throw new HttpError(404, `this version has no frame ${n} (it has ${meta.frames})`);
  const b = box && [box.x, box.y, box.w, box.h].map(Math.round), out = path.join(dir, "frames", `${n}${b ? `-${b.join("_")}` : ""}.jpg`); if (fs.existsSync(out)) return out;
  return once(out, () => slot(async () => {
    fs.mkdirSync(path.dirname(out), { recursive: true }); const tmp = out.replace(/\.jpg$/, ".tmp.jpg");
    const vf = b ? ["-vf", `drawbox=x=${b[0]}:y=${b[1]}:w=${b[2]}:h=${b[3]}:color=black@0.8:t=10,drawbox=x=${b[0] + 2}:y=${b[1] + 2}:w=${Math.max(1, b[2] - 4)}:h=${Math.max(1, b[3] - 4)}:color=yellow:t=6`] : [];
    await ff(...(n ? ["-ss", ((n - 0.5) / rate(meta)).toFixed(6)] : []), "-i", path.join(dir, "final.mp4"), ...vf, "-frames:v", "1", "-q:v", "2", tmp);
    if (!fs.existsSync(tmp)) throw new HttpError(500, `frame ${n} could not be read`); fs.renameSync(tmp, out); return out;
  }));
}

const TYPES: Record<string, string> = { mp4: "video/mp4", webm: "video/webm", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", glb: "model/gltf-binary", webp: "image/webp", json: "application/json", wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", svg: "image/svg+xml", woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", ico: "image/x-icon", wasm: "application/wasm", map: "application/json", webmanifest: "application/manifest+json", txt: "text/plain; charset=utf-8" };
export const extOf = (p: string) => path.extname(p).slice(1).toLowerCase();
/** A file with ETag, 304, and single byte ranges (206 / 416). */
export function serveFile(req: Request, file: string, cacheControl = "private, no-cache"): Response {
  let st: fs.Stats; try { st = fs.statSync(file); } catch { throw new HttpError(404, "not found"); } if (!st.isFile()) throw new HttpError(404, "not found");
  const etag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs * 1000).toString(36)}"`, f = Bun.file(file), head = req.method === "HEAD";
  const h: Record<string, string> = { "content-type": TYPES[extOf(file)] ?? "application/octet-stream", "accept-ranges": "bytes", etag, "last-modified": st.mtime.toUTCString(), "cache-control": cacheControl };
  if (req.headers.get("if-none-match")?.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) return new Response(null, { status: 304, headers: h });
  const m = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/), ir = req.headers.get("if-range");
  if (m && (m[1] || m[2]) && (!ir || ir === etag)) {
    const s = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2])), e = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    if (s >= st.size || e < s || (!m[1] && Number(m[2]) === 0)) return new Response(null, { status: 416, headers: { ...h, "content-range": `bytes */${st.size}` } });
    return new Response(head ? null : f.slice(s, e + 1), { status: 206, headers: { ...h, "content-range": `bytes ${s}-${e}/${st.size}`, "content-length": String(e - s + 1) } });
  }
  return new Response(head ? null : f, { headers: { ...h, "content-length": String(st.size) } });
}
