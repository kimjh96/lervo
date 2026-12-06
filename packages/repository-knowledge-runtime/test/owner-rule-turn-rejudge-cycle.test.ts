import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import type { InstructionCaptureContext } from "../src/instruction-capture-assessment.js";
import { runOwnerRuleTurnRejudgeCycle } from "../src/owner-rule-turn-rejudge-cycle.js";
import { readTurnJudgments, writeTurnJudgments } from "../src/owner-rule-turn-judgments.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const now = new Date("2026-12-06T12:00:00.000Z");
async function context(live: boolean): Promise<InstructionCaptureContext> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-rejudge-"));
  roots.push(root);
  return {
    storage: { paths: { repositoryRoot: root } } as InstructionCaptureContext["storage"],
    provider: "claude",
    signal: new AbortController().signal,
    liveWorkPending: async () => live,
    now: () => now,
  };
}

it("judges no turn while a turn runs, so it never needs the foreground share (ADR-0738)", async () => {
  const running = await context(true);
  const root = running.storage.paths.repositoryRoot;
  await writeTurnJudgments(
    root,
    [
      {
        turnKey: "t1",
        at: now.toISOString(),
        updatedAt: now.toISOString(),
        agentId: null,
        sessionDigest: "s",
        turnDigest: "d",
        provider: "claude",
        judge: null,
        status: "unchecked",
        reason: "timeout",
        rules: [],
        violations: [],
        transcript: { path: resolve(root, "missing.jsonl"), start: 0, end: 10 },
      },
    ],
    { now, waitMs: 1_000 },
  );
  expect(await runOwnerRuleTurnRejudgeCycle(running)).toEqual({ status: "yielded" });
  expect((await readTurnJudgments(root, now))[0]).toMatchObject({ status: "unchecked" });
});

it("rests when no turn waits for a judgment", async () => {
  expect(await runOwnerRuleTurnRejudgeCycle(await context(false))).toEqual({ status: "idle" });
});
