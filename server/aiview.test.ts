// The plain view of one AI step, and the names from the config.
import { expect, test } from "bun:test";
import { flagsOf, modelLabel, splitOutput, whereOf } from "../shared/aiview.ts";
import type { AiStepFull } from "../shared/types.ts";
import { config, publicConfig } from "./config.ts";
config();
const step = (o: Partial<AiStepFull>) => ({ id: "s", role: "other", model: "local-llm", status: "ok", params: {}, promptText: "Return JSON only.", outputText: "", edits: [], ...o }) as AiStepFull;
test("places and names come from the config", () => {
  expect(whereOf("local-llm")).toMatchObject({ local: true, place: "local" }); expect(whereOf("claude-opus-5.6")).toMatchObject({ local: false, place: "cloud" }); expect(whereOf("something-else").place).toBe("unknown");
  expect(modelLabel("claude-opus-5-6")).toBe("Claude Opus 5.6"); expect(modelLabel("claude-sonnet-9-1")).toBe("Claude Sonnet 9.1"); expect(JSON.stringify(publicConfig())).not.toMatch(/url|apiKey/);
});
test("the answer without thinking and log lines", () => { const p = splitOutput("INFO: loaded\n<think>hm</think>\n{\"a\": 1}"); expect(p).toMatchObject({ answer: '{"a": 1}', thinking: "hm", log: "INFO: loaded" }); });
test("flags: not JSON, and an empty answer", () => { expect(flagsOf(step({}), splitOutput("hello")).map((f) => f.id)).toContain("json"); expect(flagsOf(step({}), splitOutput("")).map((f) => f.id)).toContain("empty"); });
