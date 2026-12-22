/**
 * db — the only module that opens $DATA/studio.db (bun:sqlite, WAL). Others import these typed functions.
 * The runner calls: recordStep, addReply, listRules, listLocks, getNote, listVersions. The engine calls: listVersions, listLocks.
 */
import { Database } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";
import type { AiStep, AiStepFull, Experiment, Job, Lock, Note, Rule, Score, ScriptLine, Version } from "../shared/types.ts";
import type { Pid } from "./proc.ts";
import { DATA, HttpError, newId, now, safeId, writeAtomic } from "./util.ts";

const MIGRATIONS = [`
CREATE TABLE notes(id TEXT PRIMARY KEY, video_id TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL, origin TEXT NOT NULL, client_id TEXT);
CREATE UNIQUE INDEX notes_client ON notes(video_id, client_id);
CREATE INDEX notes_video ON notes(video_id, created_at);
CREATE TABLE replies(id INTEGER PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, by TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX replies_note ON replies(note_id);
CREATE TABLE locks(id TEXT PRIMARY KEY, video_id TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE jobs(id TEXT PRIMARY KEY, video_id TEXT NOT NULL, state TEXT NOT NULL, queued_at INTEGER NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL, input TEXT NOT NULL, pids TEXT NOT NULL DEFAULT '[]');
CREATE INDEX jobs_state ON jobs(state, queued_at);
CREATE TABLE versions(id TEXT NOT NULL, video_id TEXT NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(video_id, id));
CREATE TABLE current(video_id TEXT PRIMARY KEY, version TEXT NOT NULL);
CREATE TABLE takes(video_id TEXT NOT NULL, version TEXT NOT NULL, line INTEGER NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(video_id, line, id));
CREATE TABLE rules(id TEXT PRIMARY KEY, created_at TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE steps(id TEXT PRIMARY KEY, video_id TEXT, experiment_id TEXT, start TEXT NOT NULL, data TEXT NOT NULL, components TEXT NOT NULL DEFAULT '[]');
CREATE INDEX steps_video ON steps(video_id, start);
CREATE TABLE experiments(id TEXT PRIMARY KEY, video_id TEXT NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE scores(id INTEGER PRIMARY KEY, experiment_id TEXT NOT NULL, role TEXT NOT NULL, model TEXT NOT NULL, prompt_kind TEXT NOT NULL, picked INTEGER NOT NULL, at TEXT NOT NULL);
`, `
CREATE TABLE was_current(video_id TEXT NOT NULL, version TEXT NOT NULL, PRIMARY KEY(video_id, version));
INSERT INTO was_current SELECT video_id, version FROM current;
`];
let handle: Database | null = null, opened = "";
export function db(): Database {
  const file = path.join(DATA(), "studio.db"); if (handle && opened === file) return handle;
  close(); fs.mkdirSync(DATA(), { recursive: true });
  const d = new Database(file, { create: true }); d.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;");
  d.transaction(() => {
    const v = (d.query("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (v > MIGRATIONS.length) throw new Error(`studio.db is version ${v}, newer than this code (${MIGRATIONS.length})`);
    for (let i = v; i < MIGRATIONS.length; i++) d.exec(MIGRATIONS[i]);
    d.exec(`PRAGMA user_version=${MIGRATIONS.length}`);
  }).immediate();
  fs.chmodSync(file, 0o600); handle = d; opened = file; return d;
}
export function close() { try { handle?.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch { /* busy */ } handle?.close(); handle = null; opened = ""; }
const all = <T = any>(sql: string, ...a: any[]) => db().query(sql).all(...a) as T[];
const one = <T = any>(sql: string, ...a: any[]) => db().query(sql).get(...a) as T | null;
const run = (sql: string, ...a: any[]) => db().query(sql).run(...a);
const J = JSON.stringify, parse = <T>(r: { data: string }): T => JSON.parse(r.data);

// ---- notes. `origin` keeps where the owner made the note, so a carried note can always be placed again from the original.
export type Origin = Pick<Note, "version" | "f0" | "f1" | "frame">;
const toNote = (r: any): Note => ({ ...parse<Note>(r), replies: all("SELECT by,text,at FROM replies WHERE note_id=? ORDER BY id", r.id) });
export const listNotes = (videoId: string): Note[] => all("SELECT * FROM notes WHERE video_id=? ORDER BY created_at, rowid", videoId).map(toNote);
export const findNote = (id: string): Note | null => { const r = one("SELECT * FROM notes WHERE id=?", id); return r && toNote(r); };
export const getNote = (id: string): Note => { const n = findNote(id); if (!n) throw new HttpError(404, "no such note"); return n; };
export const noteOrigin = (id: string): Origin => JSON.parse(one("SELECT origin FROM notes WHERE id=?", id).origin);
export const noteByClient = (videoId: string, clientId: string): Note | null => { const r = one("SELECT * FROM notes WHERE video_id=? AND client_id=?", videoId, clientId); return r && toNote(r); };
export function insertNote(n: Note, clientId?: string): Note { run("INSERT INTO notes(id,video_id,status,created_at,data,origin,client_id) VALUES(?,?,?,?,?,?,?)", n.id, n.videoId, n.status, n.createdAt, J({ ...n, replies: [] }), J({ version: n.version, f0: n.f0, f1: n.f1, frame: n.frame }), clientId ?? null); return getNote(n.id); }
/** `moved` = the owner changed the position by hand, so it becomes the new origin. */
export function updateNote(id: string, patch: Partial<Note>, moved = false): Note {
  const n: Note = { ...getNote(id), ...patch, id, updatedAt: now() }; if (n.box === undefined) delete n.box; if (n.jobId === undefined) delete n.jobId;
  run("UPDATE notes SET status=?, data=? WHERE id=?", n.status, J({ ...n, replies: [] }), id);
  if (moved) run("UPDATE notes SET origin=? WHERE id=?", J({ version: n.version, f0: n.f0, f1: n.f1, frame: n.frame }), id);
  return getNote(id);
}
export const deleteNote = (id: string) => void run("DELETE FROM notes WHERE id=?", id);
export function addReply(noteId: string, by: "owner" | "ai", text: string): Note { getNote(noteId); run("INSERT INTO replies(note_id,by,text,at) VALUES(?,?,?,?)", noteId, by, text, now()); return updateNote(noteId, {}); }

// ---- locks, rules
export const listLocks = (videoId: string): Lock[] => all("SELECT data FROM locks WHERE video_id=? ORDER BY rowid", videoId).map(parse<Lock>);
export const insertLock = (l: Lock) => void run("INSERT INTO locks(id,video_id,data) VALUES(?,?,?)", l.id, l.videoId, J(l));
export const getLock = (id: string): Lock | null => { const r = one("SELECT data FROM locks WHERE id=?", id); return r && parse<Lock>(r); };
export const deleteLock = (id: string) => void run("DELETE FROM locks WHERE id=?", id);
export const listRules = (): Rule[] => all("SELECT data FROM rules ORDER BY created_at, rowid").map(parse<Rule>);
export const insertRule = (r: Rule) => void run("INSERT INTO rules(id,created_at,data) VALUES(?,?,?)", r.id, r.createdAt, J(r));
export const updateRule = (id: string, p: Partial<Rule>) => { const r = listRules().find((x) => x.id === id); if (!r) throw new HttpError(404, "no such rule"); run("UPDATE rules SET data=? WHERE id=?", J({ ...r, ...p, id }), id); };
export const deleteRule = (id: string) => { if (!run("DELETE FROM rules WHERE id=?", id).changes) throw new HttpError(404, "no such rule"); };

// ---- versions made by the Studio, the current pointer, extra takes
export const listVersions = (videoId: string): Version[] => all("SELECT data FROM versions WHERE video_id=? ORDER BY created_at, rowid", videoId).map(parse<Version>);
export const insertVersion = (videoId: string, v: Version) => void run("INSERT INTO versions(id,video_id,created_at,data) VALUES(?,?,?,?)", v.id, videoId, v.createdAt, J({ ...v, current: false }));
export const currentVersion = (videoId: string): string | null => one("SELECT version FROM current WHERE video_id=?", videoId)?.version ?? null;
export const setCurrentVersion = (videoId: string, v: string) => { run("INSERT INTO current(video_id,version) VALUES(?,?) ON CONFLICT(video_id) DO UPDATE SET version=excluded.version", videoId, v); run("INSERT OR IGNORE INTO was_current(video_id,version) VALUES(?,?)", videoId, v); };
/** Was this version ever the current one (Undo and Redo may go back to it). */
export const wasCurrent = (videoId: string, v: string) => !!one("SELECT 1 AS x FROM was_current WHERE video_id=? AND version=?", videoId, v);
/** The jobs whose result is this version, newest first. */
export const jobsWithResult = (videoId: string, v: string): Job[] => all("SELECT data FROM jobs WHERE video_id=? AND json_extract(data,'$.result')=? ORDER BY created_at DESC, rowid DESC", videoId, v).map(parse<Job>);
type Take = ScriptLine["takes"][number];
export const listTakes = (videoId: string): { version: string; line: number; take: Take }[] => all("SELECT version,line,data FROM takes WHERE video_id=? ORDER BY rowid", videoId).map((r: any) => ({ version: r.version, line: r.line, take: parse<Take>(r) }));
export const insertTake = (videoId: string, version: string, line: number, t: Take) => void run("INSERT OR IGNORE INTO takes(video_id,version,line,id,data) VALUES(?,?,?,?,?)", videoId, version, line, t.id, J({ ...t, chosen: false }));

// ---- jobs. `input` is what the caller asked for (kept for retry); `pids` are the live child processes with their start time.
export interface JobInput { currentAtStart?: string | null; confirm?: boolean; [k: string]: any }
export const getJob = (id: string): Job => { const r = one("SELECT data FROM jobs WHERE id=?", id); if (!r) throw new HttpError(404, "no such job"); return parse<Job>(r); };
export const getJobInput = (id: string): JobInput => JSON.parse(one("SELECT input FROM jobs WHERE id=?", id)?.input ?? "{}");
export const setJobInput = (id: string, i: JobInput) => void run("UPDATE jobs SET input=? WHERE id=?", J(i), id);
export const listJobs = (videoId?: string | null, limit = 200): Job[] => (videoId ? all("SELECT data FROM jobs WHERE video_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?", videoId, limit) : all("SELECT data FROM jobs ORDER BY created_at DESC, rowid DESC LIMIT ?", limit)).map(parse<Job>);
export const jobsIn = (...states: Job["state"][]): Job[] => all(`SELECT data FROM jobs WHERE state IN (${states.map(() => "?").join(",")}) ORDER BY queued_at, rowid`, ...states).map(parse<Job>);
export const insertJob = (j: Job, input: JobInput) => void run("INSERT INTO jobs(id,video_id,state,queued_at,created_at,data,input) VALUES(?,?,?,?,?,?,?)", j.id, j.videoId, j.state, Date.now(), j.createdAt, J(j), J(input));
export const saveJob = (j: Job) => void run("UPDATE jobs SET state=?, data=? WHERE id=?", j.state, J(j), j.id);
export const requeueJob = (id: string) => void run("UPDATE jobs SET queued_at=? WHERE id=?", Date.now(), id);
export const jobPids = (id: string): Pid[] => JSON.parse(one("SELECT pids FROM jobs WHERE id=?", id)?.pids ?? "[]");
export const setJobPids = (id: string, p: Pid[]) => void run("UPDATE jobs SET pids=? WHERE id=?", J(p), id);

// ---- AI steps made by the recorder: summary in the table, full text in $DATA/steps/<id>.json (mode 600, secrets already masked by the recorder)
export function recordStep(step: AiStepFull, videoId?: string): void {
  safeId(step.id, "step");
  const vid = videoId ?? (step.jobId ? one("SELECT video_id v FROM jobs WHERE id=?", step.jobId)?.v : null) ?? (step.experimentId ? one("SELECT video_id v FROM experiments WHERE id=?", step.experimentId)?.v : null) ?? null;
  writeAtomic(path.join(DATA(), "steps", `${step.id}.json`), J(step), 0o600);
  const { promptText, systemText, outputText, edits, ...summary } = step;
  run("INSERT INTO steps(id,video_id,experiment_id,start,data,components) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET video_id=excluded.video_id, experiment_id=excluded.experiment_id, data=excluded.data, components=excluded.components", step.id, vid, step.experimentId ?? null, step.start, J(summary), J([...new Set((edits ?? []).flatMap((e) => e.componentIds))]));
}
export const recordedSteps = (videoId: string): { step: AiStep; components: string[] }[] => all("SELECT data,components FROM steps WHERE video_id=? ORDER BY start", videoId).map((r: any) => ({ step: parse<AiStep>(r), components: JSON.parse(r.components) }));
export const stepVideo = (id: string): string | null => one("SELECT video_id v FROM steps WHERE id=?", id)?.v ?? null;
export function readStep(id: string): AiStepFull { const f = path.join(DATA(), "steps", `${safeId(id, "step")}.json`); if (!fs.existsSync(f)) throw new HttpError(404, "no such step"); return JSON.parse(fs.readFileSync(f, "utf8")); }

// ---- experiments and scores (true model names; jobs.ts hides them until a pick)
export const getExperiment = (id: string): Experiment => { const r = one("SELECT data FROM experiments WHERE id=?", id); if (!r) throw new HttpError(404, "no such experiment"); return parse<Experiment>(r); };
export const saveExperiment = (e: Experiment) => void run("INSERT INTO experiments(id,video_id,created_at,data) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data", e.id, e.videoId, e.createdAt, J(e));
export const openExperiments = (): Set<string> => new Set(all("SELECT data FROM experiments").map(parse<Experiment>).filter((e) => e.state !== "picked").map((e) => e.id));
export function addScores(experimentId: string, rows: { role: string; model: string; promptKind: "same" | "fuller"; picked: boolean }[]) { for (const r of rows) run("INSERT INTO scores(experiment_id,role,model,prompt_kind,picked,at) VALUES(?,?,?,?,?,?)", experimentId, r.role, r.model, r.promptKind, r.picked ? 1 : 0, now()); }
export const listScores = (): Score[] => all("SELECT role, model, prompt_kind promptKind, SUM(picked) picked, COUNT(*) tried FROM scores GROUP BY 1,2,3 ORDER BY 1, picked*1.0/COUNT(*) DESC");
export const transaction = <T>(fn: () => T): T => db().transaction(fn).immediate();
export { newId };
