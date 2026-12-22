/** Dictation: audio from the browser → local faster-whisper (small.en, CPU). One warm worker, stopped after 10 idle minutes. Nothing leaves the box. */
import fs from "node:fs";
import path from "node:path";
import { untracked } from "./proc.ts";
import { DATA, HttpError, newId } from "./util.ts";

const PY = process.env.STUDIO_WHISPER_PY; // a Python that has faster-whisper and its small.en model. Not set = no dictation
const IDLE_MS = Number(process.env.STUDIO_WHISPER_IDLE_MS ?? 600_000), MAX_BYTES = 25e6;
const EXT: Record<string, string> = { "audio/webm": "webm", "video/webm": "webm", "audio/mp4": "m4a", "video/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac", "audio/mpeg": "mp3", "audio/ogg": "ogg", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "application/octet-stream": "bin" };

function startWorker() {
  if (!PY) throw new HttpError(501, "dictation is not set up: set STUDIO_WHISPER_PY (see docs/ARCHITECTURE.md)");
  const proc = untracked(() => Bun.spawn([PY, "-I", path.join(import.meta.dir, "whisper_worker.py")], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "", HF_HUB_OFFLINE: "1", CUDA_VISIBLE_DEVICES: "", LANG: "C.UTF-8" } }));
  const reader = proc.stdout.getReader(), dec = new TextDecoder(); let buf = "";
  const next = async (): Promise<any> => { for (;;) { const i = buf.indexOf("\n"); if (i >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); return JSON.parse(l); } const { value, done } = await reader.read(); if (done) throw new HttpError(503, "the speech worker stopped"); buf += dec.decode(value, { stream: true }); } };
  return { proc, next, ready: next() };
}
let worker: ReturnType<typeof startWorker> | null = null, idle: ReturnType<typeof setTimeout> | null = null, chain: Promise<unknown> = Promise.resolve();
export const workerPid = () => (worker && worker.proc.exitCode === null ? worker.proc.pid : null);
export function stopDictation() { if (idle) clearTimeout(idle); idle = null; worker?.proc.kill(); worker = null; }

async function transcribe(file: string): Promise<string> {
  if (idle) clearTimeout(idle);
  if (!workerPid()) worker = startWorker();
  const w = worker!; let t: ReturnType<typeof setTimeout> | undefined;
  try {
    const r = await Promise.race([(async () => { await w.ready; w.proc.stdin.write(file + "\n"); w.proc.stdin.flush(); return w.next(); })(), new Promise<never>((_, no) => { t = setTimeout(() => no(new HttpError(504, "the speech worker took too long")), 90_000); })]);
    if (r.error) throw new HttpError(422, `this audio could not be read: ${r.error}`);
    return r.text;
  } catch (e) { if (!(e instanceof HttpError && e.status === 422)) stopDictation(); throw e; }
  finally { clearTimeout(t); if (worker) { idle = setTimeout(stopDictation, IDLE_MS); (idle as any).unref?.(); } }
}
export async function dictate(req: Request): Promise<{ text: string }> {
  const ext = EXT[(req.headers.get("content-type") ?? "application/octet-stream").split(";")[0].trim().toLowerCase()]; if (!ext) throw new HttpError(415, "send the audio as webm, mp4, ogg, mp3 or wav");
  const body = await req.arrayBuffer(); if (!body.byteLength) throw new HttpError(400, "no audio"); if (body.byteLength > MAX_BYTES) throw new HttpError(413, "the audio is too long");
  const file = path.join(DATA(), "tmp", `${newId("dictate")}.${ext}`); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from(body), { mode: 0o600 });
  const job = chain.then(() => transcribe(file)); chain = job.catch(() => {});
  try { return { text: await job }; } finally { fs.rmSync(file, { force: true }); }
}
