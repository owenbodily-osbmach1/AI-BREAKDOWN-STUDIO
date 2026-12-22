import { useEffect, useState, type ReactNode } from "react";
import { Play, Pause, RotateCcw, TriangleAlert } from "lucide-react";
import type { Component, ControlId, Overrides, ScriptLine } from "@shared/types";
import { modelName } from "@shared/models";
import { fileUrl, useBuilt } from "@/lib/api";
import { canChange, isActive, use, type Studio } from "@/lib/store";
import { many, nameOf } from "@/lib/util";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

const Row = ({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) => <div className="grid min-h-9 grid-cols-[112px_1fr] items-center gap-x-3 py-0.5"><span className="text-xs text-zinc-400">{label}</span><div className="flex min-w-0 items-center gap-2">{children}</div>{hint && <p className="col-start-2 pb-1 text-xs text-zinc-500">{hint}</p>}</div>;
function Pick<T extends string>({ label, value, options, onChange }: { label: string; value: T | undefined; options: readonly (T | [T, string])[]; onChange: (v: T) => void }) { return <Select value={value} onValueChange={(v) => onChange(v as T)}><SelectTrigger size="sm" aria-label={label} className="w-52"><SelectValue placeholder="Choose" /></SelectTrigger><SelectContent position="popper">{options.map((o) => { const [v, t] = Array.isArray(o) ? o : [o, o]; return <SelectItem key={v} value={v}>{t}</SelectItem>; })}</SelectContent></Select>; }
function Slide({ label, value, min, max, step, unit = "", set, onSet }: { label: string; value: number; min: number; max: number; step: number; unit?: string; set: boolean; onSet: (v: number | undefined) => void }) {
  const dec = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  return <Row label={label}><input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={(e) => onSet(+e.target.value)} className="h-1 w-52 accent-sky-400" /><span className="num w-16 text-xs text-zinc-300">{value.toFixed(dec)}{unit}</span>{set && <Back onClick={() => onSet(undefined)} />}</Row>;
}
const Back = ({ onClick }: { onClick: () => void }) => <button aria-label="Back to the saved value" title="Back to the saved value" onClick={onClick} className="rounded-sm p-1 text-sky-300 hover:bg-zinc-800"><RotateCcw className="size-3" /></button>;
function Colour({ label, value, set, onSet }: { label: string; value: string; set: boolean; onSet: (v: string | undefined) => void }) { return <Row label={label}><input type="color" aria-label={label} value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#ffffff"} onChange={(e) => onSet(e.target.value)} className="h-7 w-11 cursor-pointer rounded-md border border-zinc-700 bg-transparent p-0.5" /><span className="num text-xs text-zinc-300">{value}</span>{set && <Back onClick={() => onSet(undefined)} />}</Row>; }
/** Text that is sent to the overrides when they stop typing. */
function Words({ label, value, set, onSet, note }: { label: string; value: string; set: boolean; onSet: (v: string | undefined) => void; note?: string }) {
  const [t, setT] = useState(value); useEffect(() => setT(value), [value]);
  useEffect(() => { if (t === value) return; const x = setTimeout(() => onSet(t), 350); return () => clearTimeout(x); }, [t]); // eslint-disable-line
  return <div className="py-1"><div className="mb-1 flex items-center gap-1 text-xs text-zinc-400">{label}{set && <Back onClick={() => onSet(undefined)} />}</div><Textarea aria-label={label} value={t} onChange={(e) => setT(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") e.currentTarget.blur(); }} className="min-h-9 text-sm" />{note && <p className="mt-1 text-xs text-zinc-500">{note}</p>}</div>;
}
const num = (c: Component | undefined, keys: string[], d: number) => { for (const k of keys) { const v = c?.props[k]?.v; if (v !== null && v !== undefined && Number.isFinite(parseFloat(v))) return parseFloat(v); } return d; };
const str = (c: Component | undefined, k: string, d: string) => (typeof c?.props[k]?.v === "string" ? (c.props[k].v as string) : d);

/** Direct controls: no AI. Each change goes into one set of overrides; ApplyBar shows the cost. */
export function Controls({ st, c, ids }: { st: Studio; c?: Component; ids: ControlId[] }) {
  const ov = use(st, (s) => s.ov), m = use(st, (s) => s.m)!, has = (x: ControlId) => ids.includes(x), any = (k: Component["kind"]) => (c?.kind === k ? c : m.components.find((x) => x.kind === k));
  const cap = any("caption"), mu = any("music"), line = c?.line ? m.script.find((l) => l.n === c.line) : undefined, key = String(c?.line ?? ""), ch = st.change.bind(st), C = ov.captions ?? {}, G = (c && ov.graphics?.[c.id]) || {};
  const capSet = (p: Partial<NonNullable<Overrides["captions"]>>) => ch((o) => { o.captions = { ...o.captions, ...p }; }), gfx = (p: object) => ch((o) => { o.graphics = { ...o.graphics, [c!.id]: { ...o.graphics?.[c!.id], ...p } }; }), mus = (p: object) => ch((o) => { o.music = { ...o.music, ...p }; }), gr = (p: object) => ch((o) => { o.grade = { ...o.grade, ...p }; });
  return (
    <div data-controls className="space-y-1">
      {has("take") && line && <Takes st={st} line={line} />}
      {has("line") && line && <NewWords st={st} line={line} />}
      {has("gap") && c?.line && (() => { const prev = m.script.filter((l) => l.n < c.line!).at(-1), now = num(c, ["gapBeforeS"], line ? Math.max(0, (line.f0 - (prev?.f1 ?? 0)) / m.fps) : 0); return <Slide label="Pause before" unit=" s" min={0} max={2} step={0.05} value={ov.gaps?.[key] ?? Math.round(now * 100) / 100} set={ov.gaps?.[key] !== undefined} onSet={(v) => ch((o) => { o.gaps = { ...o.gaps, [key]: v as number }; })} />; })()}
      {has("text") && c?.kind === "caption" && <Words label="Caption text" value={C.text?.[c.id] ?? c.text ?? ""} set={C.text?.[c.id] !== undefined} onSet={(v) => capSet({ text: { ...C.text, [c.id]: (v === c.text ? undefined : v) as string } })} note="Only this caption. The voice does not change." />}
      {has("text") && c?.kind === "graphic" && <Words label="Text on the screen" value={G.text ?? c.text ?? ""} set={G.text !== undefined} onSet={(v) => gfx({ text: v === c.text ? undefined : v })} />}
      {has("graphicStyle") && c && <>
        <Slide label="Size" unit="×" min={0.5} max={2} step={0.05} value={G.scale ?? num(c, ["scale"], 1)} set={G.scale !== undefined} onSet={(v) => gfx({ scale: v })} />
        <Colour label="Colour" value={G.color ?? str(c, "color", "#ffffff")} set={G.color !== undefined} onSet={(v) => gfx({ color: v })} />
        <Slide label="Left or right" unit=" px" min={-200} max={200} step={2} value={G.dx ?? num(c, ["dx"], 0)} set={G.dx !== undefined} onSet={(v) => gfx({ dx: v })} />
        <Slide label="Up or down" unit=" px" min={-400} max={400} step={2} value={G.dy ?? num(c, ["dy"], 0)} set={G.dy !== undefined} onSet={(v) => gfx({ dy: v })} />
        <Row label="Show it"><label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-sky-400" checked={!(G.hide ?? c.props.hidden?.v === true)} onChange={(e) => gfx({ hide: e.target.checked === (c.props.hidden?.v !== true) ? undefined : !e.target.checked })} />On the screen</label></Row>
      </>}
      {has("captionStyle") && <>
        <p className="pt-2 text-xs font-medium text-zinc-300">Style of all captions</p>
        {(m.fonts ?? []).length > 0 && <Row label="Font"><Pick label="Caption font" value={C.font ?? (m.fonts ?? []).find((f) => f === str(cap, "font", ""))} options={m.fonts ?? []} onChange={(v) => capSet({ font: v })} />{C.font && <Back onClick={() => capSet({ font: undefined })} />}</Row>}
        <Slide label="Size" unit=" px" min={28} max={90} step={1} value={C.sizePx ?? num(cap, ["sizePx", "size"], 54)} set={C.sizePx !== undefined} onSet={(v) => capSet({ sizePx: v })} />
        <Colour label="Colour" value={C.color ?? str(cap, "color", "#ffffff")} set={C.color !== undefined} onSet={(v) => capSet({ color: v })} />
        <Colour label="Key word" value={C.keyColor ?? str(cap, "keyColor", "#ffd23f")} set={C.keyColor !== undefined} onSet={(v) => capSet({ keyColor: v })} />
        <Slide label="Height on screen" unit=" %" min={10} max={95} step={1} value={Math.round((C.y ?? (num(cap, ["y"], 0.705) > 1 ? num(cap, ["y"], 0) / m.h : num(cap, ["y"], 0.705))) * 100)} set={C.y !== undefined} onSet={(v) => capSet({ y: v === undefined ? undefined : v / 100 })} />
        <Row label="Animation"><Pick label="Caption animation" value={C.animation ?? (/pop|scale/i.test(str(cap, "animation", "")) ? "pop" : /fade/i.test(str(cap, "animation", "")) ? "fade" : undefined)} options={[["pop", "Pop"], ["fade", "Fade"], ["none", "None"]]} onChange={(v) => capSet({ animation: v })} />{C.animation && <Back onClick={() => capSet({ animation: undefined })} />}</Row>
      </>}
      {has("music") && <>
        <Slide label="Music level" min={0} max={1.5} step={0.05} value={ov.music?.gain ?? num(mu, ["gain", "volume", "level"], 0.8)} set={ov.music?.gain !== undefined} onSet={(v) => mus({ gain: v })} />
        <Slide label="Start in the song" unit=" s" min={0} max={90} step={0.5} value={ov.music?.startS ?? num(mu, ["startS", "start"], 0)} set={ov.music?.startS !== undefined} onSet={(v) => mus({ startS: v })} />
      </>}
      {has("grade") && <>
        <p className="pt-2 text-xs font-medium text-zinc-300">Colour of the whole video</p>
        {([["brightness", "Brightness"], ["contrast", "Contrast"], ["saturation", "Saturation"], ["warmth", "Warmth"]] as const).map(([k, t]) => { const mid = k === "warmth" ? 0 : 1, now = num(any("shot"), [k], mid); return <Slide key={k} label={t} min={mid - 0.5} max={mid + 0.5} step={0.05} value={ov.grade?.[k] ?? now} set={ov.grade?.[k] !== undefined} onSet={(v) => gr({ [k]: v === now ? undefined : v })} />; })}
      </>}
    </div>
  );
}

let playing: HTMLAudioElement | null = null;
export function Sound({ src, label }: { src: string; label: string }) {
  const [on, set] = useState(false), [bad, setBad] = useState(false);
  const go = () => { if (on) { playing?.pause(); return; } playing?.pause(); const a = new Audio(src); playing = a; a.onplay = () => set(true); a.onpause = a.onended = () => set(false); a.onerror = () => { set(false); setBad(true); }; void a.play().catch(() => {}); };
  return <Button variant="secondary" size="icon-sm" disabled={bad} aria-label={`${on ? "Stop" : "Play"} ${label}`} title={bad ? "This file cannot be played" : undefined} onClick={go}>{on ? <Pause className="fill-current" /> : <Play className="fill-current" />}</Button>;
}
function Takes({ st, line }: { st: Studio; line: ScriptLine }) {
  const ov = use(st, (s) => s.ov), ok = useBuilt("takes"), busy = use(st, (s) => s.jobs.some((j) => j.kind === "takes" && isActive(j))), pick = ov.takes?.[String(line.n)] ?? line.takes.find((t) => t.chosen)?.id, picked = ov.takes?.[String(line.n)];
  // the Apply bar takes room at the bottom of the panel: keep the take they picked in sight
  useEffect(() => { if (!picked) return; const go = () => document.querySelector(`[data-take="${CSS.escape(picked)}"]`)?.scrollIntoView({ block: "nearest" }); const t = [setTimeout(go, 60), setTimeout(go, 350), setTimeout(go, 900)]; return () => t.forEach(clearTimeout); }, [picked]);
  return (
    <div className="pb-2">
      <ul role="radiogroup" aria-label="Takes" className="divide-y divide-zinc-800/70">{line.takes.map((t, i) => (
        <li key={t.id} data-take={t.id} className="flex min-h-10 items-center gap-2.5 py-1">
          <Sound src={fileUrl(st.s.id, t.file)} label={`take ${i + 1}`} />
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2"><input type="radio" name={`take-${line.n}`} className="accent-sky-400" checked={pick === t.id} onChange={() => st.change((o) => { o.takes = { ...o.takes, [String(line.n)]: (t.chosen ? undefined : t.id) as string }; })} /><span className="min-w-0"><span className="block text-sm">Take {i + 1}{t.chosen && <span className="text-zinc-400"> · in the video</span>}</span><span className="block truncate text-xs text-zinc-500">{[t.engine && modelName(t.engine), t.seed !== null && t.seed !== undefined ? `seed ${t.seed}` : "seed not recorded", t.lenS !== undefined ? `${t.lenS.toFixed(2)} s` : null].filter(Boolean).join(" · ")}</span></span></label>
          {t.ok !== undefined && <span className={cn("shrink-0 text-xs", t.ok ? "text-emerald-400" : "text-amber-300")} title={t.asr}>{t.ok ? "✓ words match" : "⚠ words differ"}</span>}
        </li>))}</ul>
      {ok ? <Button variant="outline" size="sm" className="mt-2" disabled={busy} onClick={() => void st.takes(line.n, ov.lines?.[String(line.n)])}>{busy ? "Making takes…" : "3 more takes"}</Button> : <p className="mt-2 text-xs text-zinc-500">New takes are not built yet.</p>}
    </div>
  );
}
function NewWords({ st, line }: { st: Studio; line: ScriptLine }) {
  const ov = use(st, (s) => s.ov), k = String(line.n), v = ov.lines?.[k];
  return <Words label="Words of this line" value={v ?? line.spoken} set={v !== undefined} onSet={(x) => st.change((o) => { o.lines = { ...o.lines, [k]: (!x || x === line.spoken ? undefined : x) as string }; })} note={v !== undefined ? "Press “3 more takes” to hear the new words. Then choose a take." : undefined} />;
}

/** The cost of the changes, and the one Apply button. */
export function ApplyBar({ st }: { st: Studio }) {
  const ov = use(st, (s) => s.ov), im = use(st, (s) => s.impact), state = use(st, (s) => s.impactState), err = use(st, (s) => s.impactError), applying = use(st, (s) => s.applying), ch = use(st, canChange), m = use(st, (s) => s.m)!, locks = use(st, (s) => s.locks), job = use(st, (s) => s.jobs.find((j) => j.id === s.applying)), ok = useBuilt("edit") && useBuiltImpact();
  const n = Object.values(ov).reduce((a, g) => a + Object.values(g as object).reduce((b: number, v) => b + (v && typeof v === "object" ? Object.keys(v).length : 1), 0), 0);
  if (!n || !ch) return null; void m;
  const frames = (r: [number, number][]) => { const s = new Set<number>(); for (const [a, b] of r) for (let i = a; i < b; i++) s.add(i); return s.size; }, comp = im ? frames(im.composeFrames) : 0, ren = im ? frames(im.renderFrames) : 0, hit = im?.locksHit ?? [], ask = !!im?.needsOwner || hit.length > 0;
  const noTake = Object.keys(ov.lines ?? {}).filter((k) => !ov.takes?.[k]).map(Number).sort((x, y) => x - y); // new words need a take of the new words first: without one the run fails
  return (
    <div data-apply role="region" aria-label="Changes that are not applied" className="shrink-0 border-t border-zinc-700 bg-popover px-4 py-3">
      {state === "loading" && <p className="text-sm text-zinc-400">Working out the cost…</p>}
      {state === "error" && <p role="alert" className="text-sm text-rose-300">The cost cannot be worked out: {err}</p>}
      {state === "ok" && im && <div className="space-y-1 text-sm">
        <p data-impact><b className="font-medium">About {im.estS < 90 ? `${Math.max(1, Math.round(im.estS))} s` : `${Math.round(im.estS / 60)} min`}</b><span className="text-zinc-400"> · {comp ? `${many(comp, "frame")} drawn again` : "only the sound changes"}{ren ? ` · ${many(ren, "3D frame")} rendered again` : ""} · {im.lengthDeltaFrames ? `video ${im.lengthDeltaFrames > 0 ? "longer" : "shorter"} by ${(Math.abs(im.lengthDeltaFrames) / m.fps).toFixed(1)} s` : "same length"}</span></p>
        {hit.length > 0 && <p className="flex gap-1.5 text-rose-300"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" />This changes {many(hit.length, "part")} you locked: {hit.map((h) => { const l = locks.find((x) => x.id === h), c = m.components.find((x) => x.id === (l?.target ?? h)); return c ? nameOf(c) : "a locked range"; }).join(", ")}.</p>}
        {im.needsOwner && <p className="flex gap-1.5 text-amber-300"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" />{im.needsOwner}</p>}
      </div>}
      {noTake.length > 0 && <p data-notake className="mt-1 flex gap-1.5 text-sm text-amber-300"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" />{noTake.length > 1 ? `Lines ${noTake.join(" and ")} have` : `Line ${noTake[0]} has`} new words but no take of them yet. Press “3 more takes”, then pick one of the new takes.</p>}
      <div className="mt-2 flex items-center gap-2"><span className="flex-1 text-xs text-zinc-400" aria-live="polite">{applying ? job?.steps.find((s) => s.state === "doing")?.name ?? "Waiting…" : many(n, "change")}</span>
        <Button variant="ghost" size="sm" disabled={!!applying} onClick={() => st.setOv({})}>Reset</Button>
        <Button size="sm" data-applybtn disabled={!ok || state !== "ok" || !!applying || noTake.length > 0} onClick={() => void st.apply(ask)}>{!ok ? "Not built yet" : applying ? "Working…" : noTake.length ? "Pick a take first" : ask ? "Yes, apply it" : "Apply"}</Button></div>
    </div>
  );
}
const useBuiltImpact = () => useBuilt("impact");
