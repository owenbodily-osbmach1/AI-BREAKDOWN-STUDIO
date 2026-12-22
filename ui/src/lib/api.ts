import { useSyncExternalStore } from "react";

/** status 0 = the server cannot be reached; 501 = that section is not built yet. */
export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }
export const isDown = (e: unknown) => e instanceof ApiError && (e.status === 0 || e.status >= 502 || e.status === 500);

// ---- "not built yet" (501) is remembered per route family, so its controls can be hidden or disabled
const unbuilt = new Set<string>(), subs = new Set<() => void>();
const family = (path: string) => { const p = path.split("?")[0].split("/").slice(2); return p[0] === "videos" ? p[2] ?? "videos" : p[2] === "rerun" ? "rerun" : p[0]; };
const mark = (f: string, missing: boolean) => { if (missing === unbuilt.has(f)) return; if (missing) unbuilt.add(f); else unbuilt.delete(f); subs.forEach((s) => s()); };
export const useBuilt = (f: string) => useSyncExternalStore((s) => { subs.add(s); return () => subs.delete(s); }, () => !unbuilt.has(f));

export async function api<T>(path: string, method = "GET", body?: unknown, raw?: BodyInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(path, { method, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)), headers: raw || body === undefined ? undefined : { "content-type": "application/json" }, credentials: "same-origin" });
  } catch { throw new ApiError(0, "The server cannot be reached."); }
  const f = family(path);
  if (r.status === 501) { mark(f, true); throw new ApiError(501, "Not built yet."); }
  if (!r.ok) { const e = (await r.json().catch(() => null)) as { error?: string } | null; throw new ApiError(r.status, r.status === 401 ? "You are not signed in. Open the login link again." : e?.error ?? `The server answered ${r.status}.`); }
  mark(f, false);
  return (r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text()) as T;
}
export const vurl = (id: string, rest = "") => `/api/videos/${encodeURIComponent(id)}${rest}`;
export const mediaUrl = (id: string, version: string, file: string) => vurl(id, `/media/${encodeURIComponent(version)}/${file}`);
export const fileUrl = (id: string, path: string) => (/^(https?:|\/api\/)/.test(path) ? path : vurl(id, `/file?path=${encodeURIComponent(path)}`));

export interface StreamEvent { type: "job" | "notes" | "video" | "log"; id: string; data: any }
export function stream(on: (e: StreamEvent) => void, onState: (up: boolean) => void): () => void {
  const es = new EventSource("/api/stream");
  const take = (m: MessageEvent) => { try { const d = JSON.parse(m.data); on(d.type ? d : { type: m.type, id: d.id, data: d.data ?? d }); } catch { /* keep-alive */ } };
  es.onmessage = take; for (const t of ["job", "notes", "video", "log"]) es.addEventListener(t, take as EventListener);
  es.onopen = () => onState(true); es.onerror = () => onState(false);
  return () => es.close();
}

/** The "What was made" board of a video (shared/made.ts). */
export const made = (videoId: string) => api<import("@shared/made").MadeBoard>(vurl(videoId, "/made"));
