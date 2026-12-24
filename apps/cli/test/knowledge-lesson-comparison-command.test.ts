import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { coverCall, type LessonComparisonRecord } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import {
  lessonComparisonReport,
  runKnowledgeLessonComparison,
} from "../src/knowledge-lesson-comparison-command.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lesson-comparison-command-"));
  roots.push(root);
  return async (...args: string[]) => {
    let out = "";
    let err = "";
    const code = await runKnowledgeLessonComparison([...args, "--root", root], {
      cwd: root,
      stdout: (text: string) => void (out += text),
      stderr: (text: string) => void (err += text),
    });
    return { code, out, err };
  };
}

describe("lervo knowledge lesson-comparison (ADR-0928)", () => {
  it("starts one trial at a time and ends it early", async () => {
    const run = await repository();
    expect((await run("report")).out).toContain("No lesson comparison trial was started here.");
    const started = JSON.parse((await run("start", "--days", "3", "--json")).out);
    expect(Date.parse(started.endsAt) - Date.parse(started.startedAt)).toBe(3 * 86_400_000);
    const again = await run("start", "--days", "3");
    expect(again.code).toBe(1);
    expect(again.err).toContain(started.id);
    expect((await run("stop")).code).toBe(0);
    expect(JSON.parse((await run("report", "--json")).out).trial).toMatchObject({
      id: started.id,
      running: false,
    });
    expect((await run("stop")).code).toBe(1);
  });

  it.each([
    [["start"]],
    [["start", "--days", "0"]],
    [["start", "--days", "15"]],
    [["start", "--days", "1.5"]],
    [["report", "--days", "2"]],
    [[]],
  ])("refuses %j", async (args) => {
    const run = await repository();
    expect((await run(...args)).code).toBe(1);
  });

  it("counts each arm's turns of this trial alone, and what lies outside both", () => {
    const now = new Date("2026-12-24T09:00:00.000Z");
    let record: LessonComparisonRecord | null = null;
    for (const [trialId, key] of [
      ["trial-0", "evt_turn0000"],
      ["trial-1", "evt_turn0000"],
      ["trial-1", "evt_turn0000"],
      ["trial-1", "evt_turn0001"],
      ["trial-1", null],
    ] as const)
      record = coverCall(record, {
        trialId,
        agentId: "agt_1",
        provider: "claude",
        transcriptPath: "/t.jsonl",
        turn: key === null ? null : { key, openedAt: now.toISOString() },
        lessons: 2,
        toolUseId: null,
        kinds: ["commit"],
        digest: "a",
        now,
      }).record;
    const trial = {
      id: "trial-1",
      startedAt: now.toISOString(),
      endsAt: "2026-12-25T09:00:00.000Z",
    };
    const report = lessonComparisonReport(trial, { records: [record!], unreadable: 1 }, now);
    expect(report.arms.compare).toMatchObject({
      sessions: 1,
      turns: 1,
      calls: 2,
      outcomes: { sent_same: 1, answers_hold: 1 },
    });
    expect(report.arms.control).toMatchObject({ turns: 1, calls: 1, outcomes: { counted: 1 } });
    expect(report).toMatchObject({ unplacedCalls: 1, unreadableSessions: 1 });
    expect(report.turns.map(({ arm }) => arm).sort()).toEqual(["compare", "control"]);
  });
});
