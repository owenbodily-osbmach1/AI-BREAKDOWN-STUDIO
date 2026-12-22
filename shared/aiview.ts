// Plain view of one AI step, for a person who does not read code: where it ran, the answer without thinking and log lines,
// and health flags with one plain sentence each. Pure code, no AI, no files: the server, the mock and the tests use it.
import type { AiStep, AiStepFull, StepFlag, StepView, Where } from "./types";
import { knownModel, voiceId } from "./models";

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

/** Where a model ran, from the configured models. Any other Claude model runs in the cloud. */
export function whereOf(model: string): Where {
  const m = knownModel(voiceId(model ?? "")), name = m?.label ?? model;
  if (m?.where === "local") return { local: true, place: "local", text: `Local: ${name}, on your own computers`, short: "own computer" };
  if (m || /claude/i.test(model ?? "")) return { local: false, place: "cloud", text: `Cloud: ${modelLabel(model)}`, short: "cloud" };
  return { local: false, place: "unknown", text: "Where it ran was not recorded", short: "not recorded" };
}

/** A short, plain model name: "Claude Opus 5.6", or the label from the config. */
export function modelLabel(model: string): string {
  const m = knownModel(voiceId(model ?? "")); if (m) return m.label;
  const c = (model ?? "").toLowerCase().match(/^claude-([a-z]+)-(\d+)[-.](\d+)/);
  return c ? `Claude ${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}.${c[3]}` : model;
}

// ---- output splitter
/** Log lines that tools print. They are never part of the answer. */
const LOG = [
  /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:[,.]\d+)?\s+-\s+\S+\s+-\s+(?:DEBUG|INFO|WARNING|ERROR|CRITICAL)\b/, // Python logging
  /^(?:DEBUG|INFO|WARNING|ERROR):\s+\S/, // uvicorn and similar
  /^\s*\d{1,3}%\|/, // progress bars
];
const RULE = /^\s*[─━═]{12,}/; // a line of a boxed banner
const THINK_HEAD = /^(?:reasoning|thinking):\s*$/i; // a runner that prints the thinking under a heading

export interface Parts { answer: string; thinking: string; log: string; exact: boolean }
/**
 * Split raw output into the final answer, the thinking and log noise.
 * `hint` is the exact final answer when the importer knows it. Without it, text after a "reasoning:" heading counts as thinking to the end.
 */
export function splitOutput(raw: string, hint?: string): Parts {
  let text = raw ?? "", answer = "", exact = false;
  const thinking: string[] = [], log: string[] = [], rest: string[] = [];
  // <think> blocks of models that print them
  text = text.replace(/<think>([\s\S]*?)(<\/think>|$)/g, (_m, t: string) => { thinking.push(t.trim()); return ""; });
  const h = hint?.trim();
  if (h) { const at = text.lastIndexOf(h); if (at >= 0) { answer = h; exact = true; text = text.slice(0, at) + "\n" + text.slice(at + h.length); } }
  let mode: "text" | "think" | "banner" = "text";
  for (const line of text.split("\n")) {
    if (RULE.test(line)) { log.push(line); mode = mode === "banner" ? "text" : mode === "think" ? "think" : "banner"; continue; }
    if (mode === "banner") { log.push(line); continue; }
    if (THINK_HEAD.test(line)) { mode = "think"; thinking.push(""); continue; }
    if (LOG.some((r) => r.test(line))) { log.push(line); continue; }
    if (mode === "think") { thinking[thinking.length - 1] += line + "\n"; continue; }
    rest.push(line);
  }
  const other = rest.join("\n").trim();
  if (exact) { if (other) log.push(other); } // with an exact answer, anything else is not the answer
  else answer = other;
  return { answer: answer.trim(), thinking: thinking.map((t) => t.trim()).filter(Boolean).join("\n\n"), log: log.join("\n").trim(), exact };
}

// ---- health flags
/** True if the prompt asks for a JSON answer. */
export const asksJson = (prompt: string) => /\b(?:return|reply|answer|respond|output|give|print)\b[^.\n]{0,80}\bJSON\b/i.test(prompt) || /\bJSON\s+(?:only|object|array)\b/i.test(prompt);
/** The answer is JSON, alone or in one code fence. */
export function isJson(answer: string): boolean {
  const t = answer.trim(), fence = t.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/);
  for (const x of [t, fence?.[1]]) { if (!x) continue; try { JSON.parse(x); return true; } catch {} }
  return false;
}
/** The prompt stops in the middle: a lone backslash at the end, or an open quote. Import bugs leave this. */
export const looksCut = (prompt: string) => { const t = prompt.trimEnd(); return /\\$/.test(t) || (t.match(/(?<!\\)"/g)?.length ?? 0) % 2 === 1 && /"\w*$/.test(t); };
/** Placeholders of a code template that were never filled in. */
export const looksTemplate = (prompt: string) => /\$\{[^}]{1,200}\}/.test(prompt);

export interface FlagCtx { children?: AiStep[]; checks?: { level: StepFlag["level"]; text: string }[] }
export function flagsOf(s: AiStepFull, p: Parts, ctx: FlagCtx = {}): StepFlag[] {
  const f: StepFlag[] = [], add = (id: string, level: StepFlag["level"], text: string) => f.push({ id, level, text });
  const prompt = s.promptText ?? "";
  if (s.status === "failed") add("failed", "red", "This step failed.");
  if (s.status === "cancelled") add("cancelled", "amber", "This step was stopped before the end.");
  if (s.promptState === "missing") add("prompt-missing", "red", "The real prompt was not saved. You see the code that was meant to build it.");
  else if (s.promptState === "rebuilt") add("prompt-rebuilt", "amber", "The prompt was not saved when it ran. The Studio rebuilt it from the same files, which have not changed since.");
  else if (s.promptState === "cut" || looksCut(prompt)) add("prompt-cut", "red", "The saved prompt is cut off. The end of the request is missing.");
  else if (s.promptState === "template" || looksTemplate(prompt)) add("prompt-template", "red", "The saved prompt is an unfilled code template, not what the AI got.");
  if (s.promptState === undefined && s.params?.promptFixed) add("prompt-fixed", "green", String(s.params.promptFixed));
  if (s.role !== "voice") {
    const ans = p.answer.length, th = p.thinking.length;
    if (!ans) add("empty", "red", p.thinking ? "No answer was found after the thinking." : "The answer is empty.");
    if (th && th / (th + ans) >= 0.5) add("thinking", "amber", `Most of the output is thinking: ${Math.round((100 * th) / (th + ans))}%. The answer is only ${fmt(ans)} characters.`);
    if (p.log) add("log", "amber", `The output has ${fmt(p.log.length)} characters of log lines from other tools. They are not part of the answer.`);
    if (s.outputState === "printed") add("printed", "amber", "This is not the AI's own answer. A helper script read the answer and printed this. The raw answer was not saved.");
    else if (ans && asksJson(prompt) && !isJson(p.answer)) add("json", "red", `The prompt asked for JSON. The answer is not valid JSON${/^\s*[{[]\s*'/.test(p.answer) ? ": it uses single quotes, like Python" : ""}.`);
  }
  const kids = (ctx.children ?? []).filter((c) => c.model && c.model !== s.model);
  if (kids.length && !s.edits?.length && (Number(s.params?.toolCalls ?? 0) <= 6)) { const w = whereOf(kids[0].model); add("wrapper", "amber", `This step only started another model: ${modelLabel(kids[0].model)}${w.local ? ` on your ${w.short}` : ""}. ${modelLabel(s.model)} just passed the job on.`); }
  for (const c of ctx.checks ?? []) add("checked", c.level, c.text);
  return f;
}

/** The view that the Inspect tab shows. `plain` comes from a data file, `children` are the steps it started. */
export function viewOf(s: AiStepFull, ctx: FlagCtx & { plain?: StepView["plain"] } = {}): StepView {
  const p = splitOutput(s.outputText ?? "", s.answerText);
  return { where: whereOf(s.model), answer: p.answer, thinking: p.thinking, log: p.log, exact: p.exact, flags: flagsOf(s, p, { children: ctx.children, checks: ctx.plain?.checks ?? ctx.checks }), plain: ctx.plain ?? voicePlain(s), size: { prompt: (s.promptText ?? "").length, answer: p.answer.length, thinking: p.thinking.length, log: p.log.length } };
}
/** Voice steps need no AI to say what they did. */
export function voicePlain(s: AiStep): StepView["plain"] {
  if (s.role !== "voice") return null;
  const n = s.title.match(/line (\d+)/i)?.[1], seed = s.params?.seed ?? s.title.match(/seed (\d+)/i)?.[1], used = !/not used/i.test(s.title);
  return { asked: `Read line ${n ?? "?"} aloud (take with seed ${seed ?? "not recorded"}).`, answered: used ? "Used in the video." : "Not used in the video.", by: "The Studio, from the step record" };
}
export const worst = (f: StepFlag[]): StepFlag["level"] | null => (f.some((x) => x.level === "red") ? "red" : f.some((x) => x.level === "amber") ? "amber" : f.length ? "green" : null);
