import type { Component, How, Note, ScriptLine, VideoManifest } from "@shared/types";

/** 1149 → "0:38.30" */
export const tc = (f: number, fps = 30) => { const s = Math.max(0, f) / fps, m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(2).padStart(5, "0")}`; };
/** 1149 → "0:38" */
export const ts = (f: number, fps = 30) => { const s = Math.floor(Math.max(0, f) / fps); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
export const spanText = (a: number, b: number, fps = 30) => `${ts(a, fps)}.${Math.floor(((a / fps) % 1) * 10)}–${ts(b, fps)}.${Math.floor(((b / fps) % 1) * 10)}`;
export const dur = (ms: number) => { const s = ms / 1000; if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`; const m = Math.round(s / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
export const ago = (iso: string) => { const s = (Date.now() - Date.parse(iso)) / 1000; if (!Number.isFinite(s)) return ""; return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }); };
export const big = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e3 ? `${Math.round(n / 1e3)} k` : String(n));
export const many = (n: number, one: string, more = one + "s") => `${n} ${n === 1 ? one : more}`;
export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

export const KIND: Record<Component["kind"], string> = { shot: "Picture", model: "3D", graphic: "Text", caption: "Caption", voice: "Voice", music: "Music", sfx: "Sound" };
/** The words that identify a part on the timeline. */
export const labelOf = (c: Component) => ((c.kind === "voice" || c.kind === "caption" ? c.text : undefined) ?? c.label).replace(/\s+/g, " ");
export const nameOf = (c: Component) => (c.kind === "voice" ? `Voice line ${c.line ?? ""}`.trim() : c.kind === "graphic" || c.kind === "caption" ? `${KIND[c.kind]} “${clip((c.text ?? c.label).replace(/\s+/g, " "), 34)}”` : `${KIND[c.kind]} · ${clip(c.label, 38)}`);
export const HOW: Record<How, string> = { file: "from file", ai: "found by AI", logged: "from the log", missing: "not recorded" };
export const compAt = (m: VideoManifest, track: Component["track"], f: number) => m.components.find((c) => c.track === track && f >= c.f0 && f < c.f1);
export const lineAt = (m: VideoManifest, f: number): number => { let n = -1; m.script.forEach((l, i) => { if (f >= l.f0) n = i; }); return n; };
export const voiceOf = (m: VideoManifest, n: number) => m.components.find((c) => c.kind === "voice" && c.line === n);
export const targetText = (m: VideoManifest, n: Pick<Note, "targets" | "f0" | "f1">) => { const cs = n.targets.map((t) => m.components.find((c) => c.id === t)); if (!cs.length) return n.f0 <= 0 && n.f1 >= m.frames ? "Whole video" : `This moment, ${spanText(n.f0, n.f1, m.fps)}`; if (cs.length > 1) return `${cs.length} parts`; return cs[0] ? nameOf(cs[0]) : n.targets[0]; };

const norm = (w: string) => w.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Longest common subsequence as index pairs. */
function lcs(a: string[], b: string[]): [number, number][] {
  const n = a.length, m = b.length, d = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) d[i][j] = a[i] && a[i] === b[j] ? d[i + 1][j + 1] + 1 : Math.max(d[i + 1][j], d[i][j + 1]);
  const out: [number, number][] = []; let i = 0, j = 0;
  while (i < n && j < m) if (a[i] && a[i] === b[j]) out.push([i++, j++]); else if (d[i + 1][j] >= d[i][j + 1]) i++; else j++;
  return out;
}
/** Word differences: which words of each side have no match on the other side. Punctuation and case do not count. */
export function wordDiff(a: string, b: string) {
  const A = a.split(/\s+/).filter(Boolean), B = b.split(/\s+/).filter(Boolean), p = lcs(A.map(norm), B.map(norm)), ia = new Set(p.map((x) => x[0])), ib = new Set(p.map((x) => x[1]));
  return { a: A.map((w, i) => ({ w, same: ia.has(i) || !norm(w) })), b: B.map((w, i) => ({ w, same: ib.has(i) || !norm(w) })) };
}
/** Give each written word a start time in frames. The heard words can differ ("11,000" for "eleven thousand"), so gaps between matches are shared out. */
export function wordFrames(l: ScriptLine, fps: number): number[] {
  const W = l.spoken.split(/\s+/).filter(Boolean), H = l.words; if (!H.length) return W.map((_, i) => l.f0 + ((l.f1 - l.f0) * i) / W.length);
  if (W.length === H.length) return H.map((h) => h.s * fps);
  const at: (number | null)[] = W.map(() => null); for (const [i, j] of lcs(W.map(norm), H.map((h) => norm(h.w)))) at[i] = H[j].s * fps;
  at[0] ??= H[0].s * fps; const end = H[H.length - 1].e * fps;
  for (let i = 1; i < at.length; i++) if (at[i] === null) { let k = i; while (k < at.length && at[k] === null) k++; const a = at[i - 1]!, b = k < at.length ? at[k]! : end; for (let q = i; q < k; q++) at[q] = a + ((b - a) * (q - i + 1)) / (k - i + 1); }
  return at as number[];
}
/** Put overlapping clips on separate rows. Short clips take the first rows; long backgrounds go to the last ones. */
export function pack(cs: Component[]): { rows: number; row: Map<string, number> } {
  const rows: Component[][] = [], row = new Map<string, number>();
  for (const c of [...cs].sort((a, b) => a.f1 - a.f0 - (b.f1 - b.f0) || a.f0 - b.f0)) { let r = rows.findIndex((q) => q.every((x) => x.f1 <= c.f0 || x.f0 >= c.f1)); if (r < 0) r = rows.push([]) - 1; rows[r].push(c); row.set(c.id, r); }
  return { rows: Math.max(1, rows.length), row };
}
