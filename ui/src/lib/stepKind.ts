// What kind of work an AI step did, with an icon and a colour, and whether it ran local or in the cloud.
// Used by Inspect ("All AI steps", the plain card) and by the Board tab. Keep the export names stable.
import { createElement } from "react";
import { Box, Captions, Code, Eye, FileText, Map, Mic, Music, Search, type LucideIcon } from "lucide-react";
import type { AiStep, Component } from "@shared/types";
import { whereOf } from "@shared/aiview";
import { cn } from "@/lib/utils";

export type StepKindId = "3d" | "voice" | "captions" | "music" | "map" | "text" | "code" | "review" | "research";
export interface StepKind { kind: StepKindId; label: string; Icon: LucideIcon; colour: string /* tailwind text colour */ }
export const KINDS: Record<StepKindId, StepKind> = {
  "3d": { kind: "3d", label: "3D or picture", Icon: Box, colour: "text-violet-300" },
  voice: { kind: "voice", label: "Voice", Icon: Mic, colour: "text-sky-300" },
  captions: { kind: "captions", label: "Captions", Icon: Captions, colour: "text-amber-300" },
  music: { kind: "music", label: "Music or sound", Icon: Music, colour: "text-pink-300" },
  map: { kind: "map", label: "Map or data", Icon: Map, colour: "text-emerald-300" },
  text: { kind: "text", label: "Script or text", Icon: FileText, colour: "text-zinc-300" },
  code: { kind: "code", label: "Code or build", Icon: Code, colour: "text-blue-300" },
  review: { kind: "review", label: "Review or check", Icon: Eye, colour: "text-teal-300" },
  research: { kind: "research", label: "Research or fact-check", Icon: Search, colour: "text-teal-300" },
};
const FROM_PART: Record<Component["kind"], StepKindId> = { shot: "3d", model: "3d", voice: "voice", caption: "captions", music: "music", sfx: "music", graphic: "text" };

/** The kind of a step: from the parts it made first (the most common part kind), then from its role and title. Reviews and research go by role. */
export function stepKind(step: Pick<AiStep, "role" | "title">, parts: Pick<Component, "kind">[] = []): StepKind {
  const checks = step.role === "review" || step.role === "research" || step.role === "script"; // a check did not make its parts; a script step goes by role
  if (parts.length && !checks) { const n: Partial<Record<StepKindId, number>> = {}; for (const p of parts) { const k = FROM_PART[p.kind]; n[k] = (n[k] ?? 0) + 1; } if (Object.keys(n).length > 1 && ["code", "edit", "fix"].includes(step.role)) return KINDS.code; return KINDS[(Object.entries(n).sort((a, b) => b[1]! - a[1]!)[0][0]) as StepKindId]; }
  const t = step.title ?? "";
  if (step.role === "voice") return KINDS.voice;
  if (step.role === "review" && /fact/i.test(t)) return KINDS.research;
  if (step.role === "review") return KINDS.review;
  if (step.role === "research") return /\b(map|count|data|layer)/i.test(t) ? KINDS.map : KINDS.research;
  if (step.role === "3d") return KINDS["3d"];
  if (step.role === "script") return KINDS.text;
  if (/caption|keyword/i.test(t)) return KINDS.captions;
  if (/\b(map|layer)\b/i.test(t)) return KINDS.map;
  if (step.role === "code" || step.role === "edit" || step.role === "fix") return KINDS.code;
  return KINDS.text;
}
/** True if the model runs on the owner's own machines. */
export const isLocal = (model: string) => whereOf(model).local;
/** A small chip: "Local" in green, "Cloud" in grey, or "Not recorded" for a model that is not in the settings. */
export function WhereChip({ model, className }: { model: string; className?: string }) {
  const w = whereOf(model);
  return createElement("span", { "data-where": w.place, title: w.text, className: cn("inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-2xs font-medium", w.local ? "bg-emerald-400/15 text-emerald-300" : "bg-zinc-700/60 text-zinc-300", className) }, w.local ? "Local" : w.place === "cloud" ? "Cloud" : "Not recorded");
}
/** The kind icon in its colour. */
export function KindIcon({ kind, className }: { kind: StepKind; className?: string }) {
  return createElement(kind.Icon, { "aria-label": kind.label, className: cn("size-3.5 shrink-0", kind.colour, className) });
}
