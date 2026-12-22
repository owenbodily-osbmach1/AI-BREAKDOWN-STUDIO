// The picture of one frame. The same frame number always gives the same picture.
import { createCanvas, GlobalFonts, type SKRSContext2D } from "@napi-rs/canvas";
import path from "node:path";
import { captions, FPS, H, OV, pages, root, shots, titles, W } from "./timeline.ts";
for (const [w, name] of [[900, "Inter Black"], [700, "Inter Bold"]]) GlobalFonts.registerFromPath(path.join(root, `node_modules/@fontsource/inter/files/inter-latin-${w}-normal.woff2`), String(name));
export const cv = createCanvas(W, H);
const c: SKRSContext2D = cv.getContext("2d"), clamp = (x: number) => Math.max(0, Math.min(1, x)), ease = (u: number) => 1 - (1 - clamp(u)) ** 3;
const write = (s: string, x: number, y: number, px: number, font: string, color: string) => { c.font = `${px}px "${font}"`; c.textAlign = "center"; c.lineJoin = "round"; c.lineWidth = px / 5; c.strokeStyle = "rgba(0,0,0,0.85)"; c.strokeText(s, x, y); c.fillStyle = color; c.fillText(s, x, y); };

/** One drawing per shot. `u` goes from 0 to 1 while the shot is on screen. */
const SHOTS: Record<string, (u: number) => void> = {
  idea(u) { back("#1b2a49", "#3a5a98"); const r = 90 + 12 * Math.sin(u * 12); c.shadowColor = "#ffd166"; c.shadowBlur = 80; c.fillStyle = "#ffd166"; c.beginPath(); c.arc(W / 2, 430, r, 0, 7); c.fill(); c.shadowBlur = 0; c.fillStyle = "#c9ccd3"; c.fillRect(W / 2 - 34, 430 + r, 68, 56); },
  script(u) { back("#2d1b3d", "#6b3f87"); c.fillStyle = "#f7f3e9"; c.fillRect(110, 270, W - 220, 380); c.fillStyle = "#4a4458"; for (let i = 0; i < 8; i++) c.fillRect(145, 310 + i * 40, (W - 290) * (0.6 + ((i * 37) % 40) / 100) * ease(u * 5 - i * 0.5), 12); },
  picture(u) { back("#123c3a", "#2a9d8f"); c.fillStyle = "#0b2524"; c.fillRect(80, 290, W - 160, 340); c.save(); c.beginPath(); c.rect(95, 305, W - 190, 310); c.clip(); c.fillStyle = "#8ecae6"; c.fillRect(95, 305, W - 190, 310); c.fillStyle = "#ffb703"; c.beginPath(); c.arc(140 + 240 * u, 380, 34, 0, 7); c.fill(); c.fillStyle = "#386641"; c.beginPath(); c.moveTo(95, 615); c.lineTo(210, 440); c.lineTo(300, 540); c.lineTo(370, 460); c.lineTo(W - 95, 615); c.fill(); c.restore(); },
  sound(u) { back("#3d1b22", "#b5394f"); c.fillStyle = "#ffffff"; for (let i = 0; i < 15; i++) { const h = 40 + 170 * Math.abs(Math.sin(u * 22 + i * 0.9)); c.fillRect(75 + i * 27, 460 - h / 2, 15, h); } },
};
function back(a: string, b: string) { const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, a); g.addColorStop(1, b); c.fillStyle = g; c.fillRect(0, 0, W, H); }
const on = <T extends { f0: number; f1: number }>(l: T[], n: number) => l.find((x) => n >= x.f0 && n < x.f1);

function grade() {
  const g = OV.grade; if (!g) return; const im = c.getImageData(0, 0, W, H), d = im.data, br = g.brightness ?? 1, co = g.contrast ?? 1, sa = g.saturation ?? 1, wa = (g.warmth ?? 0) * 30;
  for (let i = 0; i < d.length; i += 4) { const y = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]; for (let k = 0; k < 3; k++) d[i + k] = ((y + (d[i + k] - y) * sa) * br - 128) * co + 128 + (k === 0 ? wa : k === 2 ? -wa : 0); } c.putImageData(im, 0, 0);
}
export function draw(n: number): Uint8ClampedArray {
  c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; const s = on(shots, n)!; SHOTS[s.name]((n - s.f0) / (s.f1 - s.f0)); grade();
  const t = on(titles, n); if (t && !t.hide) { const u = ease((n - t.f0) / (0.35 * FPS)); c.globalAlpha = u; write(t.text, W / 2 + t.dx, 170 + t.dy + (1 - u) * 30, 58 * t.scale, "Inter Black", t.color); c.globalAlpha = 1; }
  const p = on(pages, n); if (p) {
    const u = (n - p.f0) / (0.13 * FPS), k = captions.animation === "pop" ? 1.12 - 0.12 * ease(u) : 1; c.globalAlpha = captions.animation === "fade" ? clamp(u) : 1; c.font = `${captions.sizePx}px "${captions.font}"`;
    const ws = p.text.split(" "), gap = c.measureText(" ").width, wide = ws.map((w: string) => c.measureText(w).width), all = wide.reduce((a: number, b: number) => a + b, 0) + gap * (ws.length - 1), fit = Math.min(1, (W - 60) / all) * k, key = ws.reduce((b: number, w: string, i: number) => (w.length > ws[b].length ? i : b), 0);
    c.translate(W / 2, captions.y * H); c.scale(fit, fit); let x = -all / 2; ws.forEach((w: string, i: number) => { write(w, x + wide[i] / 2, 0, captions.sizePx, captions.font, i === key ? captions.keyColor : captions.color); x += wide[i] + gap; }); c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1;
  }
  return c.getImageData(0, 0, W, H).data;
}
