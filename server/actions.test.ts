// The "AI actions" feed (server/actions.ts) on a temp log: lines after n, a half-written line waits, a bad line is kept as text,
// a rewritten file is read again, and files outside the work are a 404. Plus the state of a work box in server/made.ts (workOf).
import { afterAll, beforeAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "actions-")), dir = path.join(root, "proj", "work"), log = path.join(dir, "ACTIONS.jsonl");
process.env.STUDIO_ACTION_ROOTS = root;
const A = await import("./actions.ts"), M = await import("./made.ts");
const line = (o: object) => JSON.stringify({ ts: "2026-12-19T23:00:00Z", phase: "A", actor: "local-llm", action: "look", input: "in", output: "out", files: [], ok: true, ...o }) + "\n";
beforeAll(() => { fs.mkdirSync(path.join(dir, "STATUS"), { recursive: true }); fs.mkdirSync(path.join(dir, "research", "photos"), { recursive: true }); fs.writeFileSync(log, ""); });
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

test("the log is found, read after line n, and a half-written line waits for its newline", () => {
  const out = path.join(root, "outside.jpg"); fs.writeFileSync(out, "x");
  fs.appendFileSync(log, line({ files: [out] }) + line({ phase: "B", actor: "opus", ms: 12 }) + "not json\n");
  expect(A.listLogs().map((l) => l.id)).toContain(log);
  const f = A.feed(log, 0); expect(f.total).toBe(3); expect(f.lines[1]).toMatchObject({ n: 2, phase: "B", actor: "opus", ms: 12, ok: true }); expect(f.lines[2].bad).toBe("not json");
  fs.appendFileSync(log, line({ action: "half" }).slice(0, 20));
  expect(A.feed(log, 3).lines).toEqual([]);
  fs.appendFileSync(log, line({ action: "half" }).slice(20));
  expect(A.feed(log, 3).lines.map((l) => l.action)).toEqual(["half"]);
  expect(A.phaseCount(log, "A").n).toBe(2);
  // a file named in the log may be shown; one that is not, or a private name, is a 404
  expect(A.workFile(log, out)).toBe(fs.realpathSync(out));
  fs.writeFileSync(path.join(root, "other.txt"), "x");
  expect(() => A.workFile(log, path.join(root, "other.txt"))).toThrow(); expect(() => A.workFile(log, "/etc/passwd")).toThrow();
  fs.writeFileSync(path.join(dir, ".env"), "SECRET=1"); expect(() => A.workFile(log, path.join(dir, ".env"))).toThrow();
});
test("a rewritten (shorter) log is read again from the start; an unknown log is a 404", () => {
  fs.writeFileSync(log, line({ action: "fresh" }));
  expect(A.feed(log, 0).lines.map((l) => l.action)).toEqual(["fresh"]);
  expect(() => A.feed(path.join(dir, "BRIEF.md"))).toThrow();
});
test("workOf: no STATUS = running when the log has lines; a STATUS file gives state, outputs and pictures", () => {
  const w = { log, phase: "A", status: path.join(dir, "STATUS/A.json"), folder: path.join(dir, "research") };
  expect(M.workOf(w)).toMatchObject({ state: "running", actions: 1, pictures: [] });
  expect(M.workOf({ ...w, phase: "Z" }).state).toBe("waiting");
  fs.writeFileSync(path.join(dir, "research/photos/p1.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])); fs.writeFileSync(path.join(dir, "research/photos/bad.jpg"), "<html>"); // a failed download is left out
  fs.writeFileSync(w.status, JSON.stringify({ phase: "A", state: "done", summary: "found it", outputs: ["research/photos/p1.jpg"], blockers: [] }));
  const v = M.workOf(w); expect(v).toMatchObject({ state: "done", summary: "found it", outputs: [path.join(dir, "research/photos/p1.jpg")] });
  expect(v.pictures).toHaveLength(1); expect(v.pictures[0].url).toContain("/api/actions/file?log=");
});
