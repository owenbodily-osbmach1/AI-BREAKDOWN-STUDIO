// The plain view of AI steps for the Inspect tab, and the "AI use" summary. Pure rules in shared/aiview.ts; this file reads the data.
// Plain summaries (asked / answered / who wrote them / checked facts) are data: $DATA/plain/<stepId>.json. No AI runs here.
import fs from "node:fs";
import path from "node:path";
import type { AiStep, AiStepFull, AiUse, StepPlain, StepView } from "../shared/types.ts";
import { viewOf, whereOf } from "../shared/aiview.ts";
import * as db from "./db.ts";
import * as man from "./manifest.ts";
import { DATA, safeId } from "./util.ts";

/** The hand-checked summary of a step, or null. A broken file counts as none. */
export function plainOf(id: string): StepPlain | null {
  const f = path.join(DATA(), "plain", `${safeId(id, "step")}.json`); if (!fs.existsSync(f)) return null;
  try { const j = JSON.parse(fs.readFileSync(f, "utf8")); return typeof j.asked === "string" && typeof j.answered === "string" ? { asked: j.asked, answered: j.answered, by: String(j.by ?? "not recorded"), ...(Array.isArray(j.checks) ? { checks: j.checks } : {}) } : null; } catch { return null; }
}
/** Steps of all videos, for the "started another model" rule. */
const allSteps = (): AiStep[] => man.videoIds().flatMap((v) => { try { return man.rawManifest(v).steps.concat(db.recordedSteps(v).map((r) => r.step)); } catch { return []; } });

export function stepView(s: AiStepFull, steps: AiStep[] = allSteps()): StepView {
  const plain = plainOf(s.id);
  return viewOf(s, { children: steps.filter((x) => x.parentId === s.id), ...(plain ? { plain } : {}) });
}

const cache = new Map<string, { sig: string; view: StepView }>();
/** View of a step by id, cached by the mtime of its step and plain files. */
function cachedView(id: string, steps: AiStep[]): StepView | null {
  const f = path.join(DATA(), "steps", `${id}.json`), pf = path.join(DATA(), "plain", `${id}.json`); if (!fs.existsSync(f)) return null;
  const sig = `${fs.statSync(f).mtimeMs}|${fs.existsSync(pf) ? fs.statSync(pf).mtimeMs : 0}|${steps.filter((x) => x.parentId === id).map((x) => x.model).join(",")}`, hit = cache.get(f);
  if (hit?.sig === sig) return hit.view;
  try { const view = stepView(db.readStep(id), steps); cache.set(f, { sig, view }); return view; } catch { return null; }
}

/** Steps per model, local against cloud, total time, and the steps with red or amber flags. Without a video: all videos. */
export function aiUse(video: string | null, hidden: Set<string> = new Set()): AiUse {
  const ids = video ? [video] : man.videoIds(), every = allSteps(), out: AiUse = { video, steps: 0, local: 0, cloud: 0, ms: 0, models: [], flagged: [] };
  const seen = new Set<string>(); // the same turn is imported into each video it worked on: count it once in "all videos"
  for (const v of ids) {
    let steps: AiStep[]; try { const m = man.rawManifest(v); steps = [...m.steps, ...db.recordedSteps(v).map((r) => r.step).filter((s) => !m.steps.some((x) => x.id === s.id))]; } catch { continue; }
    for (const s0 of steps) {
      const s = s0.experimentId && hidden.has(s0.experimentId) ? { ...s0, model: "hidden" } : s0; // a running blind test does not show its models
      const key = video ? s.id : s.id.replace(new RegExp(`^${v}-(?=[ab][0-9a-f]{7,})`), ""); if (seen.has(key)) continue; seen.add(key);
      const w = whereOf(s.model), ms = typeof s.params?.activeMs === "number" ? (s.params.activeMs as number) : s.ms || 0;
      out.steps++; if (w.local) out.local++; else out.cloud++; out.ms += ms;
      const row = out.models.find((x) => x.model === s.model) ?? (out.models.push({ model: s.model, where: w, steps: 0, ms: 0 }), out.models.at(-1)!); row.steps++; row.ms += ms;
      const view = s.model === "hidden" ? null : cachedView(s.id, every); const bad = view?.flags.filter((f) => f.level !== "green") ?? [];
      if (bad.length) out.flagged.push({ id: s.id, video: v, title: s.title, model: s.model, where: w, level: bad.some((f) => f.level === "red") ? "red" : "amber", flags: bad });
    }
  }
  out.models.sort((a, b) => b.steps - a.steps); out.flagged.sort((a, b) => (a.level === b.level ? 0 : a.level === "red" ? -1 : 1));
  return out;
}
