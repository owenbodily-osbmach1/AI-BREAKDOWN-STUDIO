#!/usr/bin/env bun
/**
 * AI Breakdown Studio server. Binds 127.0.0.1:4481 only (STUDIO_PORT, STUDIO_DATA for tests); put a proxy with HTTPS in front to reach it from another device.
 * The routes are listed in docs/ARCHITECTURE.md. Each request needs the login cookie or the bearer token; each write also needs the same origin.
 */
import fs from "node:fs";
import path from "node:path";
import type { AiStep } from "../shared/types.ts";
import * as actions from "./actions.ts";
import * as aiview from "./aiview.ts";
import * as auth from "./auth.ts";
import * as db from "./db.ts";
import { dictate, stopDictation } from "./dictate.ts";
import { publicConfig } from "./config.ts";
import * as events from "./events.ts";
import * as jobs from "./jobs.ts";
import * as made from "./made.ts";
import * as man from "./manifest.ts";
import * as media from "./media.ts";
import { inject, mask, need } from "./modules.ts";
import * as notes from "./notes.ts";
import { HttpError, bad, missingPrograms, newId, now, realpathOrNull } from "./util.ts";

type Ctx = { req: Request; url: URL; p: string[]; body: () => Promise<any> };
type Handler = (c: Ctx) => unknown;
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
const text = (v: string) => new Response(v, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
const STREAMED = ["wav", "mp3", "m4a", "ogg", "jpg", "jpeg", "png", "webp", "mp4", "glb"];

const routes: [method: string, pattern: RegExp, Handler][] = [];
/** "/api/videos/:id" → each :x matches one path part */
const on = (method: string, pattern: string, h: Handler) => void routes.push([method, new RegExp(`^${pattern.replace(/\./g, "\\.").replace(/:\w+/g, "([^/]+)")}$`), h]);
const video = (id: string) => { man.rawManifest(id); return id; };

on("GET", "/api/videos", () => man.summaries());
on("GET", "/api/videos/:id", async ({ p, url }) => blind(await man.getManifest(p[0], url.searchParams.get("version"))));
on("GET", "/api/videos/:id/media/:version/:file", async ({ req, p }) => media.serveFile(req, await media.mediaFile(p[0], p[1], p[2])));
on("GET", "/api/videos/:id/file", async ({ req, url, p }) => {
  const q = url.searchParams.get("path") ?? bad("path is missing");
  // a file of a work node is not in the manifest: it is allowed when it belongs to that work's folder, log or STATUS files
  const f = await man.allowedFile(p[0], q, url.searchParams.get("version")).catch((e) => made.workFile(p[0], q) ?? Promise.reject(e));
  return showFile(req, f, q, url);
});
on("GET", "/api/actions", () => actions.listLogs());
on("GET", "/api/actions/feed", ({ url }) => actions.feed(url.searchParams.get("log") ?? bad("log is missing"), Number(url.searchParams.get("after") ?? 0)));
on("GET", "/api/actions/file", ({ req, url }) => { const q = url.searchParams.get("path") ?? bad("path is missing"); return showFile(req, actions.workFile(url.searchParams.get("log") ?? bad("log is missing"), q), q, url); });
on("GET", "/api/steps/:id", ({ p }) => { const s = db.readStep(p[0]); return s.experimentId && db.openExperiments().has(s.experimentId) ? { ...hideStep(s), systemText: undefined, promptText: HIDDEN } : { ...s, view: aiview.stepView(s) }; });
on("GET", "/api/videos/:id/ai-use", ({ p }) => aiview.aiUse(video(p[0]), db.openExperiments()));
on("GET", "/api/ai-use", () => aiview.aiUse(null, db.openExperiments()));
on("GET", "/api/videos/:id/made", ({ p }) => made.madeBoard(video(p[0]), db.openExperiments()));
on("GET", "/api/videos/:id/made/file/:name", ({ req, p }) => media.serveFile(req, made.madeFile(video(p[0]), p[1])));
on("POST", "/api/steps/:id/rerun", async ({ p, body }) => jobs.rerun(p[0], await body()));
on("GET", "/api/videos/:id/notes", ({ p }) => db.listNotes(video(p[0])));
on("POST", "/api/videos/:id/notes", async ({ p, body }) => notes.createNote(video(p[0]), await body()));
on("GET", "/api/videos/:id/notes.md", async ({ p, url }) => text(await notes.notesMd(video(p[0]), url.searchParams.get("ids")?.split(",").filter(Boolean))));
on("PATCH", "/api/notes/:nid", async ({ p, body }) => notes.patchNote(p[0], await body()));
on("DELETE", "/api/notes/:nid", ({ p }) => notes.removeNote(p[0]));
on("POST", "/api/notes/:nid/replies", async ({ p, body }) => notes.reply(p[0], await body()));
on("GET", "/api/notes/:nid/frame.jpg", async ({ req, p }) => media.serveFile(req, await notes.noteFrame(db.getNote(p[0]))));
on("POST", "/api/dictate", ({ req }) => dictate(req));
on("GET", "/api/videos/:id/locks", ({ p }) => db.listLocks(video(p[0])));
on("POST", "/api/videos/:id/locks", async ({ p, body }) => {
  const b = await body(), v = man.getVersion(video(p[0]), b.version); if (b.kind !== "picture" && b.kind !== "audio") bad("kind must be picture or audio");
  if (!Number.isInteger(b.f0) || !Number.isInteger(b.f1) || b.f0 < 0 || b.f1 <= b.f0 || b.f0 >= v.frames) bad("the range is outside the video"); if (b.noteId !== undefined && db.getNote(String(b.noteId)).videoId !== p[0]) bad("this note is on another video");
  db.insertLock({ id: newId("l"), videoId: p[0], version: v.id, kind: b.kind, f0: b.f0, f1: Math.min(b.f1, v.frames), ...(typeof b.target === "string" ? { target: b.target.slice(0, 200) } : {}), ...(b.noteId !== undefined ? { noteId: b.noteId } : {}) }); events.emit("notes", p[0], { locks: true }); return db.listLocks(p[0]);
});
on("DELETE", "/api/locks/:lid", ({ p }) => { const l = db.getLock(p[0]); if (!l) throw new HttpError(404, "no such lock"); db.deleteLock(l.id); events.emit("notes", l.videoId, { locks: true }); return db.listLocks(l.videoId); });
on("POST", "/api/videos/:id/impact", async ({ p, body }) => jobs.impact(video(p[0]), await body()));
on("POST", "/api/videos/:id/edit", async ({ p, body }) => jobs.edit(video(p[0]), await body()));
on("POST", "/api/videos/:id/takes", async ({ p, body }) => jobs.takes(video(p[0]), await body()));
on("POST", "/api/videos/:id/send", async ({ p, body }) => jobs.send(video(p[0]), await body()));
on("POST", "/api/videos/:id/current", async ({ p, body }) => { const b = await body(); if (typeof b.version !== "string") bad("version is missing"); return blind(await jobs.switchCurrent(video(p[0]), b.version)); });
on("GET", "/api/jobs", ({ url }) => db.listJobs(url.searchParams.get("video")).map(jobs.publicJob));
on("GET", "/api/jobs/:jid", ({ p }) => jobs.publicJob(db.getJob(p[0])));
on("GET", "/api/jobs/:jid/stills/:n.jpg", ({ req, p }) => { const list = db.getJob(p[0]).stills ?? [], s = /^\d+$/.test(p[1]) ? list[Number(p[1])] : undefined, f = s && man.realInside(s); if (!f || !["jpg", "jpeg", "png", "webp"].includes(media.extOf(f))) throw new HttpError(404, "no such still"); return media.serveFile(req, f); });
on("POST", "/api/jobs/:jid/stop", ({ p }) => jobs.stop(p[0]));
on("POST", "/api/jobs/:jid/continue", async ({ p, body }) => jobs.resume(p[0], await body().catch(() => ({}))));
on("POST", "/api/jobs/:jid/retry", async ({ p, body }) => jobs.retry(p[0], await body()));
on("POST", "/api/jobs/:jid/decide", async ({ p, body }) => jobs.decide(p[0], await body()));
on("GET", "/api/rules", () => db.listRules());
on("POST", "/api/rules", async ({ body }) => { const b = await body(); db.insertRule({ id: newId("r"), text: ruleText(b.text), createdAt: now(), enabled: b.enabled !== false, ...(typeof b.fromNote === "string" ? { fromNote: db.getNote(b.fromNote).id } : {}) }); return db.listRules(); });
on("PATCH", "/api/rules/:rid", async ({ p, body }) => { const b = await body(); db.updateRule(p[0], { ...(b.text !== undefined ? { text: ruleText(b.text) } : {}), ...(b.enabled !== undefined ? { enabled: b.enabled === true } : {}) }); return db.listRules(); });
on("DELETE", "/api/rules/:rid", ({ p }) => { db.deleteRule(p[0]); return db.listRules(); });
on("GET", "/api/config", () => publicConfig());
on("GET", "/api/models", async () => { const r = await need("runner", "MODELS"); return r.listModels ? r.listModels() : r.MODELS; });
on("POST", "/api/videos/:id/experiments", async ({ p, body }) => jobs.experiment(video(p[0]), await body()));
on("GET", "/api/experiments/:eid", ({ p }) => jobs.shownExperiment(db.getExperiment(p[0])));
on("GET", "/api/experiments/:eid/arms/:arm/output", ({ req, p }) => { const a = db.getExperiment(p[0]).arms.find((x) => x.id === p[1]), f = a && a.outputKind !== "text" && a.outputKind !== "version" ? man.realInside(a.output) : null; if (!f || !STREAMED.includes(media.extOf(f))) throw new HttpError(404, "no such result"); return media.serveFile(req, f); });
on("POST", "/api/experiments/:eid/pick", async ({ p, body }) => jobs.shownExperiment(jobs.pick(p[0], await body())));
on("GET", "/api/scores", () => db.listScores());
on("GET", "/api/stream", () => events.stream());

/** A picture or sound streams; any other file is shown as text (at most 4 MB, masked). */
async function showFile(req: Request, f: string, q: string, url: URL) {
  if (STREAMED.includes(media.extOf(f))) return media.serveFile(req, f);
  if (!fs.statSync(f).isFile()) throw new HttpError(404, "not a file"); if (fs.statSync(f).size > 4e6) throw new HttpError(413, "this file is too large to show");
  const raw = fs.readFileSync(f); if (raw.subarray(0, 8000).includes(0)) throw new HttpError(415, "this file is not text"); const line = Number(url.searchParams.get("line"));
  return { path: q, text: await mask(raw.toString("utf8")), line: Number.isInteger(line) && line > 0 ? line : null };
}
const ruleText = (t: unknown): string => (typeof t === "string" && t.trim() && t.length <= 2000 ? t.trim() : bad("the rule needs a text of at most 2000 characters"));
const HIDDEN = "Hidden until you pick a result in this test.";
const hideStep = <T extends AiStep>(s: T): T => ({ ...s, model: "hidden", harness: "hidden", params: {}, requestedModel: undefined, filesGiven: undefined, prompt: { chars: 0, preview: HIDDEN } });
/** Steps of a test without a pick must not show their model or prompt in the manifest either. */
function blind(m: Awaited<ReturnType<typeof man.getManifest>>) { const open = db.openExperiments(); return open.size ? { ...m, steps: m.steps.map((s) => (s.experimentId && open.has(s.experimentId) ? hideStep(s) : s)) } : m; }

const MAX_JSON = 1_000_000;
async function readBody(req: Request): Promise<any> {
  const t = await req.text(); if (t.length > MAX_JSON) throw new HttpError(413, "the request is too large"); if (!t.trim()) return {};
  let b: unknown; try { b = JSON.parse(t); } catch { return bad("the body is not JSON"); } return b && typeof b === "object" && !Array.isArray(b) ? b : bad("the body must be a JSON object");
}
const page = (title: string, msg: string, status: number) => new Response(`<!doctype html><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:16px system-ui;background:#111;color:#eee;padding:2rem"><h1>${title}</h1><p>${msg}</p><p><a style="color:#8cf" href="/">Open the Studio</a></p>`, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
/** What a phone or the desktop may fetch without the login: the web app manifest and the icons. They hold nothing private. */
export const PUBLIC_FILES = new Set(["/manifest.webmanifest", "/icon.svg", "/icon-maskable.svg", "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png", "/apple-touch-icon.png"]);
const HEAD = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="dark"><meta name="theme-color" content="#09090b"><link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Studio"><meta name="apple-mobile-web-app-status-bar-style" content="black">`;
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** The page for a start without login, for example the app icon on an iPhone (it does not share Safari's login). One field: paste the link or the token. */
const loginPage = (error?: string) => new Response(`<!doctype html><html lang="en"><head>${HEAD}<title>AI Breakdown Studio: log in</title><style>body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#09090b;color:#e4e4e7;font:16px/1.5 system-ui,sans-serif}main{width:min(420px,calc(100vw - 40px));padding:24px 0}img{width:64px;height:64px;border-radius:14px}h1{font-size:20px;margin:16px 0 4px}p{color:#a1a1aa;margin:0 0 16px}label{display:block;font-size:14px;margin-bottom:6px}input{box-sizing:border-box;width:100%;height:48px;border-radius:10px;border:1px solid #3f3f46;background:#18181b;color:#fafafa;padding:0 12px;font-size:16px}button{margin-top:12px;width:100%;height:48px;border:0;border-radius:10px;background:#0ea5e9;color:#020617;font-size:16px;font-weight:600}.err{color:#fda4af}</style></head><body><main><img src="/icon-192.png" alt=""><h1>Log in to AI Breakdown Studio</h1><p>Paste the login link from your computer, or only the token. You do this once on each device.</p>${error ? `<p class="err" role="alert">${esc(error)}</p>` : ""}<form method="post" action="/login"><label for="t">Login link or token</label><input id="t" name="t" autocomplete="off" autocapitalize="off" spellcheck="false" required><button>Log in</button></form></main></body></html>`, { status: 401, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
/** After a good login, go to the app from inside the page: the SameSite=Strict cookie is then sent, also when the login came from another page. */
const loggedIn = (cookie: string) => new Response(`<!doctype html><html lang="en"><head>${HEAD}<title>AI Breakdown Studio</title><script>location.replace("/")</script></head><body style="background:#09090b;color:#e4e4e7;font:16px system-ui;padding:2rem"><p>You are logged in. <a style="color:#7dd3fc" href="/">Open the Studio</a></p></body></html>`, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "set-cookie": cookie } });
/** The token from what they pasted: a whole login link or only the token. */
const tokenFrom = (v: string) => { const t = v.trim(); try { const u = new URL(t); return u.searchParams.get("token") ?? ""; } catch { return t.replace(/^.*[?&]token=/, "").replace(/[&#\s].*$/, ""); } };

function ui(req: Request, pathname: string, dist: string): Response {
  const root = realpathOrNull(dist); if (!root || !fs.existsSync(path.join(root, "index.html"))) return page("Not built yet", "The page is not built yet. Run: bun run ui", 503);
  const want = realpathOrNull(path.join(root, pathname)); if (want && want.startsWith(root + path.sep) && fs.statSync(want).isFile()) return media.serveFile(req, want, /[-.][A-Za-z0-9_-]{8,}\.\w+$/.test(want) && !want.endsWith(".html") ? "private, max-age=31536000, immutable" : "private, no-cache");
  if (path.extname(pathname) && pathname !== "/index.html") throw new HttpError(404, "not found");
  return media.serveFile(req, path.join(root, "index.html"));
}
export interface Options { port?: number; dist?: string; modules?: Parameters<typeof inject>[0]; buildMedia?: boolean }
export async function startServer(o: Options = {}) {
  if (o.modules) inject(o.modules);
  const a = auth.auth(auth.loadToken()), dist = o.dist ?? path.join(import.meta.dir, "../ui/dist"); db.db(); media.openMedia();
  async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url), get = req.method === "GET" || req.method === "HEAD"; let pathname: string; try { pathname = decodeURIComponent(url.pathname); } catch { return json({ error: "bad path" }, 400); }
    if (url.pathname === "/login" && get) { if (!a.tokenOk(url.searchParams.get("token"))) return loginPage("This login link is not valid. Run scripts/studio.sh url on the computer to get the right one."); return loggedIn(a.setCookie(req)); } // a page, not a 302: after a redirect that began on another site Chrome does not send the Strict cookie
    // the token itself is the proof here, so this form may come from another page (the desktop opener posts it from a local file)
    if (url.pathname === "/login" && req.method === "POST") { const b = await req.text(); if (b.length > 4000) return loginPage("That is too long for a login link."); const t = tokenFrom(new URLSearchParams(b).get("t") ?? ""); return a.tokenOk(t) ? loggedIn(a.setCookie(req)) : loginPage("This link or token is not right. Copy it again from the computer: scripts/studio.sh url"); }
    if (get && PUBLIC_FILES.has(url.pathname)) { const root = realpathOrNull(dist), f = root && realpathOrNull(path.join(root, url.pathname)); if (f && f.startsWith(root + path.sep)) return media.serveFile(req, f, "public, max-age=3600"); return json({ error: "not found" }, 404); }
    if (!a.ok(req)) return !url.pathname.startsWith("/api/") && req.headers.get("accept")?.includes("text/html") ? loginPage() : json({ error: "login needed" }, 401);
    if (!get && !auth.sameOrigin(req)) return json({ error: "this request came from another site" }, 403);
    if (!url.pathname.startsWith("/api/")) { if (!get) return json({ error: "method not allowed" }, 405); return ui(req, pathname, dist); }
    let known = false;
    for (const [m, re, h] of routes) { const hit = url.pathname.match(re); if (!hit) continue; known = true; if (m !== (get ? "GET" : req.method)) continue; const p = hit.slice(1).map(decodeURIComponent), r = await h({ req, url, p, body: () => readBody(req) }); return r instanceof Response ? r : json(r); }
    return json({ error: known ? "method not allowed" : "not found" }, known ? 405 : 404);
  }
  const server = Bun.serve({ hostname: "127.0.0.1", port: o.port ?? Number(process.env.STUDIO_PORT ?? 4481), idleTimeout: 0, maxRequestBodySize: 32e6, async fetch(req) {
    let r: Response; try { r = await handle(req); } catch (e: any) { if (e instanceof HttpError) r = json({ error: e.message }, e.status, e.status === 503 ? { "retry-after": "5" } : {}); else { console.error(`${req.method} ${new URL(req.url).pathname}:`, e); r = json({ error: `the server failed: ${await mask(String(e?.message ?? e)).catch(() => "unknown error")}`.slice(0, 500) }, 500); } }
    r.headers.set("x-content-type-options", "nosniff"); r.headers.set("referrer-policy", "no-referrer"); r.headers.set("x-frame-options", "DENY"); r.headers.set("cross-origin-resource-policy", "same-origin"); return r;
  } });
  await jobs.recover(); if (o.buildMedia !== false) void media.buildCurrent();
  let stopping: Promise<void> | null = null;
  return { server, port: server.port!, stop: () => (stopping ??= (async () => { events.closeAll(); const closed = server.stop(true); media.stopMedia(); stopDictation(); await jobs.shutdown(); await closed; db.close(); })()) };
}
if (import.meta.main) {
  const no = missingPrograms(); if (no) { console.error(no); process.exit(1); }
  process.umask(0o077); const s = await startServer(); console.log(`AI Breakdown Studio on http://127.0.0.1:${s.port}`);
  const end = () => { const hard = setTimeout(() => process.exit(1), 15_000); void s.stop().then(() => { clearTimeout(hard); process.exit(0); }); };
  process.on("SIGTERM", end); process.on("SIGINT", end);
}
