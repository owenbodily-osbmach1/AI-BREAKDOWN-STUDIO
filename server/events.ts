/** The SSE hub: `GET /api/stream` sends `{type, id, data}`. */
export type StudioEvent = { type: "job" | "notes" | "video" | "log"; id: string; data: unknown };
const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
const enc = new TextEncoder();
const push = (s: string) => { const b = enc.encode(s); for (const c of clients) { try { if ((c.desiredSize ?? 0) < -1000) throw 0; c.enqueue(b); } catch { clients.delete(c); try { c.close(); } catch { /* closed */ } } } };
export const emit = (type: StudioEvent["type"], id: string, data: unknown) => push(`data: ${JSON.stringify({ type, id, data })}\n\n`);
let ping: ReturnType<typeof setInterval> | null = null;
export function stream(): Response {
  let me: ReadableStreamDefaultController<Uint8Array>;
  ping ??= setInterval(() => push(": ping\n\n"), 15_000);
  const body = new ReadableStream<Uint8Array>({ start(c) { me = c; clients.add(c); c.enqueue(enc.encode("retry: 2000\n: ok\n\n")); }, cancel() { clients.delete(me); } });
  return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
export function closeAll() { if (ping) clearInterval(ping); ping = null; for (const c of clients) try { c.close(); } catch { /* closed */ } clients.clear(); }
