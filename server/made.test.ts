// The "What was made" board from a small manifest, with and without a recipe.
import { expect, test } from "bun:test";
import { manifest } from "./runner/fixture.ts";
import { boardFrom, type Recipe } from "./made.ts";
const env = { thumb: () => undefined, fileUrl: () => undefined, plain: () => null };
test("without a recipe: parts, tracks and the final video, and a note on what is missing", () => {
  const b = boardFrom(manifest(), null, env); expect(b.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(["asset:voice:01", "asset:captions", "asset:music", "track:voice", "final"])); expect(b.gaps[0]).toContain("no recipe file");
});
test("with a recipe: sources and programs are linked to what they made; a line to nothing is named", () => {
  const r: Recipe = { schema: 1, videoId: "demo", nodes: [{ id: "src:script", layer: "source", kind: "script", title: "Script", what: "The words." }, { id: "proc:tts", layer: "process", kind: "tts", title: "Voice", what: "Speaks.", change: [{ what: "Other voice", path: "/x/voice.ts" }] }], edges: [{ source: "src:script", target: "proc:tts", kind: "feeds" }, { source: "src:script", target: "proc:none", kind: "feeds" }], assets: { "@voice": { by: ["proc:tts"] } }, gaps: [] };
  const b = boardFrom(manifest(), r, env); expect(b.edges.map((e) => e.id)).toEqual(expect.arrayContaining(["feeds:src:script>proc:tts", "makes:proc:tts>asset:voice:01"])); expect(b.gaps.some((g) => g.includes("proc:none"))).toBe(true);
});
