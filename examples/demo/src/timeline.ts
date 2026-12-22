// All times come from data/script.json, the voice files and the Studio's settings. Nothing is typed in here.
import fs from "node:fs";
import path from "node:path";
import { readWav } from "./wav.ts";
export const root = path.resolve(import.meta.dir, "..");
const json = (f: string, none: unknown = {}) => (fs.existsSync(path.join(root, f)) ? JSON.parse(fs.readFileSync(path.join(root, f), "utf8")) : none);

/** overrides.json: what the owner changed with the direct controls. studio-takes.json: the chosen voice files. The Studio writes both. */
export const OV = json("overrides.json"), TAKES = json("studio-takes.json"), S = json("data/script.json");
export const FPS: number = S.fps, W: number = S.w, H: number = S.h, captions = { ...S.captions, ...OV.captions }, music = { ...S.music, ...OV.music };
export interface Line { n: number; text: string; gapS: number; shot: string; title: string; wav: string; take: string; a: number; b: number; words: { w: string; s: number; e: number }[] }

let t = 0;
export const lines: Line[] = S.lines.map((l: any) => {
  const n = String(l.n), gapS = OV.gaps?.[n] ?? l.gapS, wav = TAKES[n]?.file ?? `voice/line-${n}.wav`, text = OV.lines?.[n] ?? l.text, d = readWav(path.join(root, wav)).seconds, a = t + gapS, words = text.split(/\s+/), all = words.join("").length;
  t = a + d; let at = a; // the demo voice gives each letter the same time; a real project reads word times from its voice tool or from speech recognition
  return { ...l, text, gapS, wav, take: TAKES[n]?.id ?? `line${n}`, a, b: t, words: words.map((w: string) => { const s = at; at += (d * w.length) / all; return { w, s, e: at }; }) };
});
export const FRAMES = Math.round((t + S.endHoldS) * FPS), f = (s: number) => Math.min(FRAMES, Math.max(0, Math.round(s * FPS)));

const span = (a: number, b: number) => ({ f0: f(a), f1: Math.max(f(a) + 1, f(b)) });
export const shots = lines.map((l, i) => ({ id: `shot:${l.shot}`, name: l.shot, ...span(i ? l.a : 0, lines[i + 1]?.a ?? FRAMES / FPS) }));
export const titles = lines.map((l, i) => { const id = `gfx:title-${l.n}`, o = OV.graphics?.[id] ?? {}; return { id, text: o.text ?? l.title, dx: o.dx ?? 0, dy: o.dy ?? 0, scale: o.scale ?? 1, color: o.color ?? "#ffffff", hide: !!o.hide, ...span(l.a, lines[i + 1]?.a ?? FRAMES / FPS) }; });
export const pages = lines.flatMap((l) => { const out: any[] = []; for (let i = 0; i < l.words.length; i += 3) { const ws = l.words.slice(i, i + 3), id = `cap:${String(l.n).padStart(2, "0")}-${out.length + 1}`; out.push({ id, line: l.n, text: OV.captions?.text?.[id] ?? ws.map((x) => x.w).join(" "), ...span(ws[0].s, l.words[i + 3]?.s ?? l.b) }); } return out; });
