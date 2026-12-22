// Headless Claude Code on the owner's login. Files only: no shell, no web, no MCP, no hooks, no CLAUDE.md.
// Check these limits again after a Claude Code update: the flags are the only fence around the agent.
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, isAbsolute, relative } from "node:path";
import type { ModelReply, ModelRequest } from "./types.ts";
import { run } from "./proc.ts";

export const FILE_TOOLS = ["Read", "Edit", "Write", "Grep", "Glob"];
/** The exact arguments. With no cwd the model gets no tools at all and can only answer. */
export function claudeArgs(req: Pick<ModelRequest, "model" | "system" | "cwd" | "params">): string[] {
  return ["claude", "-p", "--model", req.model,
    "--restricted",                       // no Bash, no WebFetch; file tools stay inside cwd, also through links
    "--safe-mode",                        // no hooks, CLAUDE.md, skills or plugins of the owner; the login still works
    "--strict-mcp-config",                // no MCP servers
    "--tools", req.cwd ? FILE_TOOLS.join(",") : "",
    "--permission-mode", "acceptEdits", "--permission-prompts", "none", // anything that would ask is refused
    "--disable-slash-commands", "--no-session-persistence",
    ...(req.params?.effort ? ["--effort", req.params.effort] : []),
    ...(req.system ? ["--system-prompt", req.system] : []),
    "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];
}
const MEDIA: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
/** One user message on stdin. Pictures are inside it, so the model has really seen them. */
export function claudeStdin(prompt: string, images: string[] = []) {
  const content: unknown[] = images.map((f) => ({ type: "image", source: { type: "base64", media_type: MEDIA[extname(f).toLowerCase()] ?? "image/jpeg", data: readFileSync(f).toString("base64") } }));
  content.push({ type: "text", text: prompt });
  return `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`;
}

const short = (s: string, n = 160) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n)} …` : t; };
/** Read the event stream: final text, tokens, real model, files opened, blocked calls. */
export function parseClaude(lines: string[], cwd?: string) {
  let text = "", served = "", tokens: ModelReply["tokens"], isError = false, tools: string[] = [], turns = 0, done = false;
  const models = new Set<string>(), read = new Set<string>(), denied: string[] = [], pending = new Map<string, string>(); let hooks = 0;
  const rel = (p: string) => !cwd ? p : isAbsolute(p) ? (relative(cwd, p) || ".") : p;
  for (const l of lines) {
    let e: any; try { e = JSON.parse(l); } catch { continue; }
    if (e.type === "system" && e.subtype === "init") { tools = e.tools ?? []; }
    if (e.type === "system" && String(e.subtype).startsWith("hook")) hooks++;
    if (e.type === "assistant") {
      if (e.message?.model && e.message.model !== "<synthetic>") models.add(e.message.model);
      for (const c of e.message?.content ?? []) if (c.type === "tool_use" && c.name === "Read" && c.input?.file_path) pending.set(c.id, rel(c.input.file_path));
    }
    if (e.type === "user") for (const c of Array.isArray(e.message?.content) ? e.message.content : []) if (c.type === "tool_result" && pending.has(c.tool_use_id) && !c.is_error) read.add(pending.get(c.tool_use_id)!);
    if (e.type === "result") {
      done = true; text = String(e.result ?? ""); isError = !!e.is_error || e.subtype !== "success"; turns = e.num_turns ?? 0;
      const u = e.usage ?? {}; tokens = { in: u.input_tokens ?? 0, out: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 };
      for (const d of e.permission_denials ?? []) denied.push(`${d.tool_name} ${short(String(d.tool_input?.file_path ?? d.tool_input?.command ?? ""), 120)}`);
      if (!text && e.subtype !== "success") text = String(e.subtype);
    }
  }
  served = [...models].join(" + ");
  return { text, served, tokens, isError, done, tools, turns, filesRead: [...read], denied, hooks };
}
/** One plain line per event, for the live log. */
export function eventLine(l: string): string | null {
  let e: any; try { e = JSON.parse(l); } catch { return null; }
  if (e.type !== "assistant") return null;
  for (const c of e.message?.content ?? []) {
    if (c.type === "tool_use") return `${({ Read: "Reads", Edit: "Edits", Write: "Writes", Grep: "Searches", Glob: "Lists" } as Record<string, string>)[c.name] ?? c.name} ${short(c.input?.file_path ? String(c.input.file_path).split("/").slice(-2).join("/") : String(c.input?.pattern ?? ""), 100)}`;
    if (c.type === "text" && c.text?.trim()) return short(c.text);
  }
  return null;
}

const NO_CLAUDE = "The claude program was not found. Install Claude Code and log in, or choose another model in studio.config.json.";
const hasClaude = () => !!Bun.which("claude", { PATH: process.env.PATH ?? "" });
export async function callClaude(req: ModelRequest): Promise<ModelReply> {
  if (!hasClaude()) return { text: "", served: "unknown", status: "failed", error: NO_CLAUDE, ms: 0, harness: "claude-code headless" };
  const args = claudeArgs(req), lines: string[] = [];
  const timeoutMs = req.params?.timeoutMs ?? 10 * 60_000;
  const r = await run(args, { cwd: req.cwd ?? tmpdir(), stdin: claudeStdin(req.prompt, req.images), timeoutMs, signal: req.signal,
    onLine: (l) => { lines.push(l); const s = req.onEvent && eventLine(l); if (s) req.onEvent!(s); } });
  const p = parseClaude(lines, req.cwd);
  const error = r.cancelled ? "Stopped." : r.timedOut ? `No answer within ${Math.round(timeoutMs / 1000)} s.`
    : !p.done ? `Claude stopped without an answer (exit ${r.code}). ${short(r.err, 300)}`
    : p.isError ? short(p.text, 300) : p.hooks ? "A hook ran inside the AI job. This must not happen; the result was not used."
    : p.served && !p.served.split(" + ").every((m) => m.startsWith(req.model)) ? `Asked for ${req.model}, but ${p.served} answered.` : undefined;
  return { text: p.text, served: p.served || "unknown", status: r.cancelled ? "cancelled" : error ? "failed" : "ok", error, ms: r.ms, tokens: p.tokens, filesRead: p.filesRead,
    harness: "claude-code headless", raw: r.out, meta: { args: args.map((a, i) => args[i - 1] === "--system-prompt" ? "(system text)" : a), tools: p.tools, turns: p.turns, blocked: p.denied } };
}
/** True when the CLI is there and logged in. It makes no model call. */
export async function claudeReady(): Promise<{ ok: boolean; why?: string }> {
  if (!hasClaude()) return { ok: false, why: NO_CLAUDE };
  try {
    const r = await run(["claude", "auth", "status"], { cwd: tmpdir(), timeoutMs: 15_000 });
    const ok = r.code === 0 && /"loggedIn":\s*true/.test(r.out); return { ok, why: ok ? undefined : "Claude is not logged in on this computer. Run claude in a terminal once and log in." };
  } catch { return { ok: false, why: "The claude program could not be started." }; }
}
