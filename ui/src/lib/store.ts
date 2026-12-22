import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { Component, Impact, Job, Lock, Note, Overrides, VideoManifest } from "@shared/types";
import { api, ApiError, isDown, stream, vurl } from "./api";
import { Player } from "./player";
import { compAt, lineAt, many, voiceOf } from "./util";

export type Tab = "notes" | "inspect" | "runs";
export const TAGS = ["voice", "timing", "text", "3d", "camera", "music"] as const;
const ALL_TAGS = [...TAGS, "fact", "cut", "idea", "code"];
export interface Draft { frame: number; text: string; tags: string[]; targets: string[]; range: [number, number] | null; box?: Note["box"]; version: string; explicit: boolean }
export interface CompareView { a: string; b: string; jobId?: string }
type Op = { k: string; kind: "create" | "patch" | "delete" | "reply" | "lock" | "unlock"; id: string; body?: any; error?: string };
interface State {
  id: string; m: VideoManifest | null; loadError: ApiError | null; view: string;
  serverNotes: Note[]; serverLocks: Lock[]; notes: Note[]; locks: Lock[]; jobs: Job[]; logs: Record<string, string[]>; ops: Op[];
  sel: string[]; range: [number, number] | null; rangeIn: number | null; draft: Draft | null; openNote: string | null; tab: Tab; focus: boolean;
  ov: Overrides; impact: Impact | null; impactState: "none" | "loading" | "ok" | "error"; impactError: string; applying: string | null;
  save: "idle" | "saving" | "saved" | "offline"; savedAt: number; live: boolean; compare: CompareView | null; sheet: "send" | "rules" | "keys" | null;
}
const empty = (id: string): State => ({ id, m: null, loadError: null, view: "", serverNotes: [], serverLocks: [], notes: [], locks: [], jobs: [], logs: {}, ops: [], sel: [], range: null, rangeIn: null, draft: null, openNote: null, tab: "notes", focus: false, ov: {}, impact: null, impactState: "none", impactError: "", applying: null, save: "idle", savedAt: 0, live: true, compare: null, sheet: null });

const tab = { get: (k: string) => { try { return JSON.parse(sessionStorage.getItem(k) ?? "null"); } catch { return null; } }, set: (k: string, v: unknown) => { try { if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } } };
const store = { get: (k: string) => { try { return JSON.parse(localStorage.getItem(k) ?? "null"); } catch { return null; } }, set: (k: string, v: unknown) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } } };
const uid = () => "local-" + crypto.getRandomValues(new Uint32Array(2)).join("");
const ACTIVE = ["queued", "working", "rendering"];
export const isActive = (j: Job) => ACTIVE.includes(j.state) || j.state === "needs_owner";
export const toCompare = (j: Job) => j.state === "ready" && !!j.result && j.changes.some((c) => !c.decision);
/** Pull "#voice" style tags out of the text. */
export function readTags(text: string): { text: string; tags: string[] } {
  const tags: string[] = []; const t = text.replace(/(^|\s)#([a-z0-9]+)\b/gi, (all, sp, w) => { const k = w.toLowerCase(); if (!ALL_TAGS.includes(k)) return all; tags.push(k); return sp ? " " : ""; });
  return { text: t.replace(/[ \t]{2,}/g, " ").trim(), tags };
}

export class Studio {
  s: State; player = new Player();
  private subs = new Set<() => void>(); private stop: (() => void) | null = null; private timer: any = 0; private impactTimer: any = 0; private flushing = false; private undoStack: (() => void)[] = [];
  constructor(id: string) { this.s = empty(id); this.s.ops = store.get(this.key("outbox")) ?? []; this.s.draft = tab.get(this.key("draft")); try { localStorage.removeItem(this.key("draft")); } catch { /* the old shared place */ } }
  private key = (k: string) => `studio:${k}:${this.s.id}`;
  sub = (fn: () => void) => { this.subs.add(fn); return () => { this.subs.delete(fn); }; };
  set(p: Partial<State>) {
    const draftChanged = "draft" in p && p.draft !== this.s.draft; this.s = { ...this.s, ...p };
    if (draftChanged) tab.set(this.key("draft"), this.s.draft);
    if ("serverNotes" in p || "ops" in p || "serverLocks" in p) this.s = { ...this.s, ...this.merge() };
    if ("ops" in p) store.set(this.key("outbox"), this.s.ops.length ? this.s.ops : null);
    this.subs.forEach((f) => f());
  }
  /** Server copy + everything not saved yet = what the screen shows. */
  private merge() {
    let notes = this.s.serverNotes, locks = this.s.serverLocks;
    for (const o of this.s.ops) {
      if (o.kind === "create") notes = [...notes.filter((n) => n.id !== o.id), o.body];
      else if (o.kind === "patch") notes = notes.map((n) => (n.id === o.id ? { ...n, ...o.body } : n));
      else if (o.kind === "delete") notes = notes.filter((n) => n.id !== o.id);
      else if (o.kind === "reply") notes = notes.map((n) => (n.id === o.id ? { ...n, replies: [...n.replies, { by: "owner" as const, text: o.body.text, at: o.body.at }] } : n));
      else if (o.kind === "lock") locks = [...locks, o.body]; else locks = locks.filter((l) => l.id !== o.id);
    }
    return { notes: [...notes].sort((a, b) => a.frame - b.frame), locks };
  }

  // ---- loading
  start() {
    void this.load(); void this.loadNotes(); void this.loadJobs(); void this.flush();
    this.stop = stream((e) => this.event(e.type, e.id, e.data), (live) => { if (live && !this.s.live) { void this.loadJobs(); void this.loadNotes(); void this.flush(); } if (live !== this.s.live) this.set({ live }); });
    this.timer = setInterval(() => { if (this.s.ops.some((o) => !o.error)) void this.flush(); if (!this.s.live && this.s.jobs.some(isActive)) void this.loadJobs(); }, 4000);
    addEventListener("online", this.flush);
    const off = this.player.on((f) => { const cs = this.s.sel.map(this.comp).filter((c): c is Component => !!c); if (cs.length && !cs.some((c) => f >= c.f0 && f < c.f1)) this.set({ sel: [] }); });
    return () => { off(); this.stop?.(); clearInterval(this.timer); clearTimeout(this.impactTimer); removeEventListener("online", this.flush); };
  }
  load = async (version?: string) => {
    try {
      const m = await api<VideoManifest>(vurl(this.s.id, version ? `?version=${encodeURIComponent(version)}` : ""));
      this.player.fps = m.fps; this.player.frames = m.frames;
      this.set({ m, loadError: null, view: version ?? m.versions.find((v) => v.current)?.id ?? m.versions.at(-1)?.id ?? "" });
    } catch (e) { if (this.s.m) toast.error((e as Error).message); else this.set({ loadError: e as ApiError }); }
  };
  loadNotes = async () => { const [n, l] = await Promise.allSettled([api<Note[]>(vurl(this.s.id, "/notes")), api<Lock[]>(vurl(this.s.id, "/locks"))]); this.set({ ...(n.status === "fulfilled" ? { serverNotes: n.value } : {}), ...(l.status === "fulfilled" ? { serverLocks: l.value } : {}) }); };
  loadJobs = async () => { try { const j = await api<Job[]>(`/api/jobs?video=${encodeURIComponent(this.s.id)}`); this.set({ jobs: j.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }); } catch { /* shown by the save state */ } };
  private event(type: string, id: string, data: any) {
    if (type === "log") { const add = typeof data === "string" ? [data] : data?.line ? [data.line] : data?.lines ?? []; this.set({ logs: { ...this.s.logs, [id]: [...(this.s.logs[id] ?? []), ...add].slice(-400) } }); }
    else if (type === "notes") void this.loadNotes();
    else if (type === "video") { if (id === this.s.id) void this.load(this.s.m?.versions.find((v) => v.id === this.s.view)?.current ? undefined : this.s.view); }
    else if (type === "job") { if (data?.id && data?.steps) this.putJob(data); else void api<Job>(`/api/jobs/${id}`).then(this.putJob).catch(() => {}); }
  }
  putJob = (j: Job) => {
    if (j.videoId !== this.s.id) return; const old = this.s.jobs.find((x) => x.id === j.id);
    this.set({ jobs: old ? this.s.jobs.map((x) => (x.id === j.id ? j : x)) : [j, ...this.s.jobs] });
    if (this.s.applying === j.id && !isActive(j)) this.set({ applying: null, ...(j.state === "ready" || j.state === "accepted" ? { ov: {}, impact: null, impactState: "none" } : {}) });
    if (old && old.state !== j.state && ["ready", "failed", "needs_owner"].includes(j.state)) {
      const [title, go] = j.state === "failed" ? ["A run failed", () => this.set({ tab: "runs" })] as const : j.state === "needs_owner" ? [j.kind === "notes" ? "The AI asks you something" : "This change waits for your yes", () => this.set({ tab: "runs" })] as const : [toCompare(j) ? "A new version is ready" : j.kind === "takes" ? "The new takes are ready" : "The run is finished", () => (toCompare(j) ? this.openCompare(j) : this.set({ tab: j.kind === "takes" ? "inspect" : "runs" }))] as const;
      if (j.state === "failed") toast.error(title, { description: j.error, action: { label: "Show", onClick: go } }); else toast(title, { action: { label: toCompare(j) ? "Compare" : "Show", onClick: go } });
      if (document.hidden && "Notification" in window && Notification.permission === "granted") new Notification("AI Breakdown Studio", { body: title });
    }
  };
  /** A second press while the first one is still on its way does nothing (a double click must not make two jobs). */
  private busy = new Set<string>(); private tabId = uid();
  /** The same for both clicks of a double click (nothing has come back yet), new after the answer: the server makes one job for one press. */
  private press = (what: string) => `${this.tabId}:${what}:${this.s.jobs.length}:${this.s.jobs[0]?.id ?? ""}`;
  private async once<T>(key: string, fn: () => Promise<T>): Promise<T | null> { if (this.busy.has(key)) return null; this.busy.add(key); try { return await fn(); } finally { this.busy.delete(key); } }
  jobAct = async (id: string, act: "stop" | "continue" | "retry" | "decide", body?: unknown) => act === "decide" ? this.act(id, act, body) : this.once(`${id}:${act}`, () => this.act(id, act, body));
  private act = async (id: string, act: "stop" | "continue" | "retry" | "decide", body?: unknown) => { try { const j = await api<Job>(`/api/jobs/${id}/${act}`, "POST", body ?? {}); this.putJob(j); return j; } catch (e) { toast.error((e as Error).message); return null; } };
  openCompare(j: Job) { if (j.result) { toast.dismiss(); this.player.pause(); this.set({ compare: { a: j.base, b: j.result, jobId: j.id } }); } }

  // ---- saving: the browser first, then the server
  private push(op: Omit<Op, "k">) { this.set({ ops: [...this.s.ops, { ...op, k: uid() }], save: "saving" }); void this.flush(); }
  flush = async () => {
    if (this.flushing) return; this.flushing = true;
    try {
      for (let o; (o = this.s.ops.find((x) => !x.error)); ) {
        try {
          const id = encodeURIComponent(o.id), v = this.s.id;
          if (o.id.startsWith("local-") && o.kind !== "create" && o.kind !== "lock") throw new ApiError(409, "The first save of this note did not work.");
          if (o.kind === "create") { const n = await api<Note>(vurl(v, "/notes"), "POST", { ...o.body, clientId: o.id }); this.set({ serverNotes: [...this.s.serverNotes.filter((x) => x.id !== n.id), n], ops: this.s.ops.filter((x) => x.k !== o!.k).map((x) => (x.id === o!.id ? { ...x, id: n.id } : x)), openNote: this.s.openNote === o.id ? n.id : this.s.openNote }); this.ids.set(o.id, n.id); continue; }
          if (o.kind === "lock") { const l = await api<Lock | Lock[]>(vurl(v, "/locks"), "POST", { ...o.body, id: undefined }); const got = Array.isArray(l) ? l : [...this.s.serverLocks, l]; this.set({ serverLocks: got, ops: this.s.ops.filter((x) => x.k !== o!.k) }); continue; }
          if (o.kind === "patch") { const n = await api<Note>(`/api/notes/${id}`, "PATCH", o.body); this.set({ serverNotes: this.s.serverNotes.map((x) => (x.id === n.id ? n : x)) }); }
          if (o.kind === "reply") { const n = await api<Note>(`/api/notes/${id}/replies`, "POST", { text: o.body.text }); this.set({ serverNotes: this.s.serverNotes.map((x) => (x.id === n.id ? n : x)) }); }
          if (o.kind === "delete") { await api(`/api/notes/${id}`, "DELETE"); this.set({ serverNotes: this.s.serverNotes.filter((x) => x.id !== o!.id) }); }
          if (o.kind === "unlock") { await api(`/api/locks/${id}`, "DELETE"); this.set({ serverLocks: this.s.serverLocks.filter((x) => x.id !== o!.id) }); }
          this.set({ ops: this.s.ops.filter((x) => x.k !== o!.k) });
        } catch (e) {
          if (isDown(e) || (e as ApiError).status === 401 || (e as ApiError).status === 501) { this.set({ save: "offline" }); return; }
          if ((e as ApiError).status === 404 && o.kind !== "create") { this.set({ ops: this.s.ops.filter((x) => x.k !== o!.k) }); continue; } // the note is gone on the server
          this.set({ ops: this.s.ops.map((x) => (x.k === o!.k ? { ...x, error: (e as Error).message } : x)) }); toast.error("The server refused a note. It is kept in this browser.", { description: (e as Error).message });
        }
      }
      if (this.s.save === "saving" || this.s.save === "offline") this.set({ save: this.s.ops.length ? "offline" : "saved", savedAt: Date.now() });
    } finally { this.flushing = false; }
  };
  private ids = new Map<string, string>(); private real = (id: string) => this.ids.get(id) ?? id;
  retrySave = () => { this.set({ ops: this.s.ops.map((o) => ({ ...o, error: undefined })), save: "saving" }); void this.flush(); };

  // ---- target
  comp = (id: string) => this.s.m?.components.find((c) => c.id === id);
  select(id: string, add = false) {
    const sel = add ? (this.s.sel.includes(id) ? this.s.sel.filter((x) => x !== id) : [...this.s.sel, id]) : [id], d = this.s.draft;
    this.set({ sel, ...(d ? { draft: this.retag({ ...d, targets: sel, explicit: true }) } : {}) });
  }
  private retag(d: Draft): Draft { const k = d.explicit && d.targets.length === 1 ? this.comp(d.targets[0])?.kind : undefined, t = k && ({ voice: "voice", caption: "text", graphic: "text", model: "3d", shot: "camera", music: "music", sfx: "music" } as const)[k]; return t && !d.tags.length ? { ...d, tags: [t] } : d; }
  span(targets: string[], range: [number, number] | null, frame: number): [number, number] {
    const m = this.s.m!, cs = targets.map((t) => this.comp(t)).filter((c): c is Component => !!c);
    if (range) return range; if (cs.length) return [Math.min(...cs.map((c) => c.f0)), Math.max(...cs.map((c) => c.f1))];
    return targets.length ? [Math.max(0, frame - m.fps), Math.min(m.frames, frame + 2 * m.fps)] : [0, m.frames];
  }

  // ---- the fast note
  openDraft(p: Partial<Draft> = {}) {
    const { m, sel, range, draft } = this.s; if (!m) return; const frame = this.player.pause();
    if (draft) { this.set({ draft: { ...draft, ...p }, tab: "notes", focus: false }); return; }
    const i = lineAt(m, frame), under = i >= 0 ? voiceOf(m, m.script[i].n) : undefined, targets = sel.length ? sel : p.box ? this.inBox(p.box, frame) : [(under ?? compAt(m, "picture", frame))?.id].filter((x): x is string => !!x);
    this.set({ draft: this.retag({ frame, text: "", tags: [], targets, range, version: this.s.view, explicit: sel.length > 0, ...p }), tab: "notes", focus: false });
  }
  /** With a box, the target is the text inside it, else the picture. */
  private inBox(b: NonNullable<Note["box"]>, f: number): string[] {
    const m = this.s.m!, n = (v: any) => (typeof v === "number" ? v : NaN), inn = (x: number, y: number) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
    const hit = m.components.filter((c) => c.kind === "graphic" && f >= c.f0 && f < c.f1 && [...(Array.isArray(c.props.items?.v) ? (c.props.items.v as any[]) : []), { x: c.props.x?.v, y: c.props.y?.v }].some((q) => inn(n(q?.x), n(q?.y)))).map((c) => c.id), shot = compAt(m, "picture", f);
    return hit.length ? hit : shot ? [shot.id] : [];
  }
  /** The parts that are on at a frame, for "what is this note about". */
  partsAt = (f: number) => { const order = ["voice", "captions", "text", "picture", "3d", "music", "sfx"]; return (this.s.m?.components ?? []).filter((c) => f >= c.f0 && f < c.f1).sort((a, b) => order.indexOf(a.track) - order.indexOf(b.track)); };
  /** What the note is about: one part, this moment (a short range, not the whole video), or the whole video. */
  about(what: string) {
    const d = this.s.draft, m = this.s.m; if (!d || !m) return;
    if (what === "whole") this.set({ draft: { ...d, targets: [], range: null, explicit: true }, range: null, rangeIn: null });
    else if (what === "moment") this.set({ draft: { ...d, targets: [], range: d.range && !d.targets.length ? d.range : [Math.max(0, d.frame - m.fps), Math.min(m.frames, d.frame + 2 * m.fps)], explicit: true } });
    else if (this.comp(what)) this.set({ draft: this.retag({ ...d, targets: [what], range: null, explicit: true, tags: [] }), range: null, rangeIn: null });
  }
  patchDraft = (p: Partial<Draft>) => { if (this.s.draft) this.set({ draft: { ...this.s.draft, ...p } }); };
  toggleTag = (t: string) => { const d = this.s.draft; if (d) this.patchDraft({ tags: d.tags.includes(t) ? d.tags.filter((x) => x !== t) : [...d.tags, t] }); };
  cancelDraft(play = true) { const had = this.s.draft?.text.trim(), d = this.s.draft; this.set({ draft: null }); if (had && d) toast("Note dropped", { action: { label: "Undo", onClick: () => this.set({ draft: d, tab: "notes" }) } }); if (play) this.player.play(); }
  saveDraft(play = true): string | null {
    const d = this.s.draft, m = this.s.m; if (!d || !m) return null; const r = readTags(d.text), tags = [...new Set([...d.tags, ...r.tags])];
    if (!r.text && !d.box && !d.tags.length) { this.cancelDraft(play); return null; }
    const [f0, f1] = this.span(d.targets, d.range, d.frame), id = uid(), at = new Date().toISOString();
    const note: Note = { id, videoId: this.s.id, version: d.version, f0, f1, frame: d.frame, targets: d.targets, text: r.text, tags, verdict: "fix", box: d.box, status: tags.includes("idea") ? "parked" : "draft", replies: [], createdAt: at, updatedAt: at };
    this.set({ draft: null, range: null, rangeIn: null, sel: d.explicit ? [] : this.s.sel }); this.push({ kind: "create", id, body: note });
    this.undoStack.push(() => { this.drop(id); this.set({ draft: d, tab: "notes" }); });
    if (play) { this.player.seek(d.frame - m.fps); this.player.play(); }
    return id;
  }
  private drop(id: string) { const r = this.real(id), o = this.s.ops.find((x) => x.kind === "create" && x.id === r); if (o && !this.flushing) this.set({ ops: this.s.ops.filter((x) => x.id !== r) }); else this.push({ kind: "delete", id: r }); }
  remove(n: Note) { this.drop(n.id); const back = () => { const id = uid(); this.push({ kind: "create", id, body: { ...n, id } }); }; this.undoStack.push(back); toast("Note deleted", { action: { label: "Undo", onClick: () => { this.undoStack = this.undoStack.filter((x) => x !== back); back(); } } }); }
  patchNote(n: Note, p: Partial<Note>) { const old = Object.fromEntries(Object.keys(p).map((k) => [k, n[k as keyof Note]])); this.push({ kind: "patch", id: this.real(n.id), body: p }); this.undoStack.push(() => this.push({ kind: "patch", id: this.real(n.id), body: old })); }
  reply(n: Note, text: string) { if (!text.trim()) return; this.push({ kind: "reply", id: this.real(n.id), body: { text: text.trim(), at: new Date().toISOString() } }); if (["accepted", "rejected", "failed", "closed", "ready"].includes(n.status)) this.push({ kind: "patch", id: this.real(n.id), body: { status: "draft" } }); }
  undo = () => { const u = this.undoStack.pop(); if (u) { u(); toast("Undone"); } else toast("Nothing to undo"); };
  approve() {
    const { m, range, sel, view } = this.s; if (!m) return; const f = this.player.pos, i = lineAt(m, f), ids = range ? [] : sel.length ? sel : [i >= 0 ? voiceOf(m, m.script[i].n)?.id : compAt(m, "picture", f)?.id].filter((x): x is string => !!x);
    const mk = (kind: Lock["kind"], f0: number, f1: number, target?: string) => { const id = uid(); this.push({ kind: "lock", id, body: { id, videoId: this.s.id, version: view, kind, f0, f1, target } }); };
    if (range) { mk("picture", ...range); mk("audio", ...range); }
    let added = 0; for (const t of ids) { const c = this.comp(t); if (c && !this.s.locks.some((l) => l.target === t)) { mk(["voice", "music", "sfx"].includes(c.track) ? "audio" : "picture", c.f0, c.f1, t); added++; } }
    if (range || added) { toast("Approved and locked", { description: "The AI cannot change it." }); this.set({ range: null, rangeIn: null }); } else toast("Already locked");
  }
  unlock(ids?: string[]) {
    const { m, range, sel, locks } = this.s, f = this.player.pos, i = m ? lineAt(m, f) : -1, t = sel.length ? sel : i >= 0 ? [voiceOf(m!, m!.script[i].n)?.id] : [];
    const hit = ids ? locks.filter((l) => ids.includes(l.id)) : locks.filter((l) => (l.target ? t.includes(l.target) : range ? l.f0 < range[1] && l.f1 > range[0] : f >= l.f0 && f < l.f1));
    for (const l of hit) this.push({ kind: "unlock", id: l.id }); toast(hit.length ? "Unlocked" : "Nothing is locked here");
  }
  mark(which: "in" | "out" | "clear") {
    const f = this.player.pos, { rangeIn, range, m } = this.s; if (!m) return;
    if (which === "clear") this.set({ range: null, rangeIn: null });
    else if (which === "in") this.set({ rangeIn: f, range: [f, Math.max(f + 1, range && range[1] > f ? range[1] : Math.min(m.frames, f + 2 * m.fps))] });
    else { const a = rangeIn ?? range?.[0] ?? Math.max(0, f - 2 * m.fps); this.set({ range: f >= a ? [a, f + 1] : [f, a], rangeIn: null }); }
  }

  // ---- direct controls
  change(fn: (o: Overrides) => void) { const ov = structuredClone(this.s.ov); fn(ov); for (const k of Object.keys(ov) as (keyof Overrides)[]) { const v = ov[k] as any; for (const q of Object.keys(v)) if (v[q] === undefined || (typeof v[q] === "object" && v[q] && !Object.keys(v[q]).length)) delete v[q]; if (!Object.keys(v).length) delete ov[k]; } this.setOv(ov); }
  setOv(ov: Overrides) {
    clearTimeout(this.impactTimer); if (!Object.keys(ov).length) { this.set({ ov, impact: null, impactState: "none" }); return; }
    this.set({ ov, impactState: "loading" });
    this.impactTimer = setTimeout(async () => { try { const impact = await api<Impact>(vurl(this.s.id, "/impact"), "POST", { base: this.base(), overrides: ov }); if (this.s.ov === ov) this.set({ impact, impactState: "ok" }); } catch (e) { if (this.s.ov === ov) this.set({ impact: null, impactState: "error", impactError: (e as Error).message }); } }, 250);
  }
  base = () => this.s.m?.versions.find((v) => v.id === this.s.view)?.id ?? this.s.view;
  apply = async (confirm: boolean) => { if (this.s.applying || !onlyCurrent(this.s)) return; this.set({ applying: "sending" }); try { const j = await api<Job>(vurl(this.s.id, "/edit"), "POST", { base: this.base(), overrides: this.s.ov, ...(confirm ? { confirm: true } : {}), press: this.press("edit") }); this.set({ applying: j.id }); this.putJob(j); } catch (e) { this.set({ applying: null }); toast.error((e as Error).message); } };
  takes = (line: number, text?: string, engine?: string) => this.once(`takes:${line}`, () => this.takesNow(line, text, engine));
  private takesNow = async (line: number, text?: string, engine?: string) => { if (!onlyCurrent(this.s)) return; try { const j = await api<Job>(vurl(this.s.id, "/takes"), "POST", { base: this.base(), line, n: 3, text, engine, press: this.press(`takes${line}`) }); this.putJob(j); toast("Making 3 takes", { description: "They appear here when they are done." }); } catch (e) { toast.error((e as Error).message); } };
  send = async (noteIds: string[], model?: string) => (await this.once("send", () => this.sendNow(noteIds, model))) ?? false;
  private sendNow = async (noteIds: string[], model?: string) => {
    if (!onlyCurrent(this.s)) return false;
    if (this.s.ops.length) await this.flush(); if (this.s.ops.length) { toast.error("Some notes are not saved on the server yet. Nothing was sent."); return false; }
    try { const j = await api<Job>(vurl(this.s.id, "/send"), "POST", { base: this.base(), noteIds, model, press: this.press("send") }); this.putJob(j); this.set({ sheet: null, tab: "runs" }); void this.loadNotes(); return true; } catch (e) { if ((e as ApiError).status === 501) toast("Sending is not built yet", { description: "Use “Copy notes for AI” for now." }); else toast.error((e as Error).message); return false; }
  };
  copyNotes = async (ids?: string[]) => {
    const { m, notes } = this.s; if (!m) return; const list = ids ?? notes.filter((n) => n.status === "draft").map((n) => n.id); let text: string;
    try { if (this.s.ops.length) throw 0; text = await api<string>(vurl(this.s.id, `/notes.md?ids=${list.map(encodeURIComponent).join(",")}`)); }
    catch { text = `# Notes for ${m.title} (${m.id}, ${this.s.view})\n\n` + notes.filter((n) => list.includes(n.id)).map((n) => `- ${(n.frame / m.fps).toFixed(2)} s, frames ${n.f0}-${n.f1 - 1}, ${n.targets.join(" + ") || "whole video"}: ${n.text} ${n.tags.map((t) => "#" + t).join(" ")}`).join("\n") + "\n"; }
    try { await navigator.clipboard.writeText(text); } catch { const t = document.createElement("textarea"); t.value = text; document.body.append(t); t.select(); document.execCommand("copy"); t.remove(); }
    toast(`Copied ${many(list.length, "note")}`, { description: "Paste them into your AI assistant." });
  };
  makeCurrent = async (version: string) => { try { const m = await api<VideoManifest>(vurl(this.s.id, "/current"), "POST", { version }); this.set({ m, view: version }); toast(`${version} is now the current version`); } catch (e) { toast.error((e as Error).message); } };
}

let current: Studio | null = null;
export const open = (id: string) => { if (current?.s.id !== id) current = new Studio(id); (window as any).__studio = current; return current; };
export const use = <T,>(st: Studio, pick: (s: State) => T): T => useSyncExternalStore(st.sub, () => pick(st.s));
/** Changes are made on the current version only. An older version is for looking (an edit on an old version, accepted later, would undo what was accepted since). */
export const canChange = (s: Pick<State, "m" | "view">) => !!s.m?.editable && s.m.versions.some((v) => v.current && v.id === s.view);
const onlyCurrent = (s: State) => { if (canChange(s)) return true; const cur = s.m?.versions.find((v) => v.current)?.id; toast.error(`You are looking at ${s.view}. Changes are made on the current version${cur ? `, ${cur}` : ""}.`); return false; };
/** Can this version become current (Make current, Undo, Redo)? Originals, accepted results and versions that were current can; a result the owner has not accepted cannot (server/jobs.ts mayBeCurrent). */
export const standing = (s: Pick<State, "m" | "jobs">, id: string): { ok: true } | { ok: false; job?: Job; outdated: boolean } => {
  const v = s.m?.versions.find((x) => x.id === id), cur = s.m?.versions.find((x) => x.current)?.id; if (!v || v.current || v.imported) return { ok: true };
  const js = s.jobs.filter((j) => j.result === id); if (!js.length || js.some((j) => j.state === "accepted")) return { ok: true }; // no run known here: the server decides
  const job = js.find((j) => j.state === "ready"); return { ok: false, job, outdated: (v.parent ?? job?.base) !== cur };
};
export const unsent = (s: { notes: Note[] }) => s.notes.filter((n) => n.status === "draft");
/** The one filled button on the editor. */
export const nextAction = (s: State): "save" | "apply" | "answer" | "compare" | "send" => (s.draft ? "save" : Object.keys(s.ov).length ? "apply" : s.jobs.some((j) => j.state === "needs_owner") ? "answer" : s.jobs.some(toCompare) ? "compare" : "send");
