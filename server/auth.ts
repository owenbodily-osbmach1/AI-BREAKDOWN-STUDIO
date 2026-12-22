/** Login token, cookie and same-origin check. The token is in $DATA/token (mode 600) and is never logged. */
import fs from "node:fs";
import path from "node:path";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { DATA } from "./util.ts";

export const COOKIE = "studio_session";
export function loadToken(): string {
  const f = path.join(DATA(), "token"); fs.mkdirSync(DATA(), { recursive: true });
  try { fs.writeFileSync(f, randomBytes(32).toString("base64url"), { mode: 0o600, flag: "wx" }); } catch (e: any) { if (e.code !== "EEXIST") throw e; }
  fs.chmodSync(f, 0o600);
  const t = fs.readFileSync(f, "utf8").trim(); if (t.length < 32) throw new Error(`${f} is damaged: delete it and start again to make a new token`);
  return t;
}
const same = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
export function auth(token: string) {
  const session = createHmac("sha256", token).update("studio-cookie-v1").digest("base64url"); // the cookie never holds the token itself
  return {
    tokenOk: (t: string | null) => !!t && same(t, token),
    ok(req: Request): boolean {
      const h = req.headers.get("authorization"), bearer = h?.match(/^Bearer (.+)$/i)?.[1];
      if (bearer && same(bearer, token)) return true;
      for (const part of (req.headers.get("cookie") ?? "").split(";")) { const i = part.indexOf("="); if (i > 0 && part.slice(0, i).trim() === COOKIE && same(part.slice(i + 1).trim(), session)) return true; }
      return false;
    },
    setCookie(req: Request): string {
      const https = req.headers.get("x-forwarded-proto") === "https" || new URL(req.url).protocol === "https:";
      return `${COOKIE}=${session}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000${https ? "; Secure" : ""}`;
    },
  };
}
/** Behind a proxy the page origin is the public host, so compare with Host and X-Forwarded-Host. A web page cannot set either header on a cross-site request without a CORS preflight, which this server never allows. */
export function sameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site"); if (site && site !== "same-origin" && site !== "none") return false;
  const o = req.headers.get("origin"); if (o === null) return true;
  let host: string; try { host = new URL(o).host; } catch { return false; } // "null"
  if (!/^https?:/.test(o) || !host) return false;
  const hosts = [req.headers.get("host"), ...(req.headers.get("x-forwarded-host") ?? "").split(",")].map((h) => h?.trim().toLowerCase().replace(/:(80|443)$/, "")).filter(Boolean);
  return hosts.includes(host.toLowerCase());
}
