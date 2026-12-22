// Strict check of an Overrides patch that a model wrote: no unknown field, no wrong type, no id that does not exist.
import type { Overrides, VideoManifest } from "../../shared/types.ts";

type Check = (v: unknown, at: string) => string | null;
const num = (lo: number, hi: number): Check => (v, at) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? null : `${at} must be a number from ${lo} to ${hi}`;
const str = (max: number): Check => (v, at) => typeof v === "string" && v.trim() && v.length <= max ? null : `${at} must be text of 1 to ${max} characters`;
const bool: Check = (v, at) => typeof v === "boolean" ? null : `${at} must be true or false`;
const color: Check = (v, at) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? null : `${at} must be a colour like #ffcc00`;
const oneOf = (...xs: string[]): Check => (v, at) => xs.includes(v as string) ? null : `${at} must be one of: ${xs.join(", ")}`;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const obj = (fields: Record<string, Check>): Check => (v, at) => {
  if (!isObj(v)) return `${at} must be an object`; if (!Object.keys(v).length) return `${at} is empty`;
  for (const [k, x] of Object.entries(v)) { if (!Object.hasOwn(fields, k)) return `${at}.${k} is not a known setting`; const e = fields[k](x, `${at}.${k}`); if (e) return e; }
  return null;
};
const map = (known: string[], what: string, val: (key: string) => Check): Check => (v, at) => {
  if (!isObj(v)) return `${at} must be an object`; if (!Object.keys(v).length) return `${at} is empty`;
  for (const [k, x] of Object.entries(v)) { if (!known.includes(k)) return `${at}: there is no ${what} "${k}"`; const e = val(k)(x, `${at}.${k}`); if (e) return e; }
  return null;
};

export const musicFiles = (m: VideoManifest) => [...new Set(m.components.filter((c) => c.track === "music").flatMap((c) => c.files.filter((f) => f.role === "media").map((f) => f.path)))];
/** Returns the reason why the patch is not usable, or null. */
export function checkOverrides(patch: unknown, m: VideoManifest): string | null {
  const ids = (k: string) => m.components.filter((c) => c.kind === k).map((c) => c.id), lines = m.script.map((l) => String(l.n));
  return obj({
    captions: obj({ font: m.fonts?.length ? oneOf(...m.fonts) : str(80), sizePx: num(16, 160), color, keyColor: color, y: num(0, 1), animation: oneOf("pop", "none", "fade"), text: map(ids("caption"), "caption", () => str(80)) }),
    graphics: map(ids("graphic"), "graphic", () => obj({ text: str(200), dx: num(-m.w, m.w), dy: num(-m.h, m.h), scale: num(0.2, 4), color, hide: bool })),
    music: obj({ file: oneOf(...musicFiles(m)), gain: num(0, 2), startS: num(0, 600) }),
    gaps: map(lines, "line", () => num(0, 5)),
    takes: map(lines, "line", (n) => oneOf(...(m.script.find((l) => String(l.n) === n)?.takes.map((t) => t.id) ?? []))),
    lines: map(lines, "line", () => str(400)),
    grade: obj({ brightness: num(0.3, 2), contrast: num(0.3, 2), saturation: num(0, 2), warmth: num(-1, 1) }),
  })(patch, "patch");
}
export function merge<T>(a: T, b: unknown): T {
  if (!isObj(a) || !isObj(b)) return b as T; const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) if (k !== "__proto__") out[k] = isObj(v) && isObj(out[k]) ? merge(out[k], v) : v;
  return out as T;
}
export const isEmpty = (o: Overrides) => !Object.keys(o).length;

/** The last complete JSON object in a model's answer (it may put text or a code fence around it). */
export function lastJson(text: string): Record<string, unknown> | null {
  for (let end = text.lastIndexOf("}"); end >= 0; end = text.lastIndexOf("}", end - 1)) {
    let best: Record<string, unknown> | null = null;
    for (let s = text.lastIndexOf("{", end); s >= 0; s = s ? text.lastIndexOf("{", s - 1) : -1) {
      try { const j = JSON.parse(text.slice(s, end + 1)); if (isObj(j)) best = j; } catch { /* keep looking further left */ }
    }
    if (best) return best;
  }
  return null;
}
