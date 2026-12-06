import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { InstructionCaptureContext } from "../src/instruction-capture-assessment.js";
import {
  runOwnerRuleTurnRejudgeCycle,
  type OwnerRuleTurnResidentAsk,
} from "../src/owner-rule-turn-rejudge-cycle.js";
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

describe("the resident's judgment of an unchecked turn (ADR-0738)", () => {
  const assistant = (id: string, text: string) =>
    JSON.stringify({
      type: "assistant",
      message: { id, model: "m", content: [{ type: "text", text }] },
    });
  const rules = [
    {
      ruleId: "rule_a",
      contentHash: "sha256:a",
      text: "Owner rule rule_a:\n# Korean\n\nAll language is Korean.",
    },
  ];

  async function unchecked() {
    const idle = await context(false);
    const root = idle.storage.paths.repositoryRoot;
    const path = resolve(root, "session.jsonl");
    const lines = [assistant("m1", "Now the diffs."), assistant("m2", "Merging it.")];
    await writeFile(path, `${lines.join("\n")}\n`);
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
          transcript: { path, start: 0, end: (await readFile(path)).length },
        },
        {
          turnKey: "t2",
          at: new Date(now.getTime() + 1).toISOString(),
          updatedAt: now.toISOString(),
          agentId: null,
          sessionDigest: "s",
          turnDigest: "d2",
          provider: "claude",
          judge: null,
          status: "unchecked",
          reason: "timeout",
          rules: [],
          violations: [],
          transcript: { path, start: 0, end: (await readFile(path)).length },
        },
      ],
      { now, waitMs: 1_000 },
    );
    return { idle, root };
  }

  /** A host that admits one call at a time, as the provider admission does per repository. */
  function oneAtATime(
    onCheck: () => "answer" | "defer" = () => "answer",
  ): OwnerRuleTurnResidentAsk {
    let inFlight = 0;
    return async (_entry, { stage }) => {
      if (inFlight > 0) return { status: "deferred" };
      inFlight += 1;
      try {
        await new Promise((done) => setTimeout(done, 5));
        if (stage === "judge")
          return {
            status: "answered",
            value: {
              schemaVersion: 1,
              kept: [],
              notJudgeable: [],
              violated: [
                {
                  rule: 0,
                  violations: [
                    { kind: "message", index: 0, quote: "Now the diffs." },
                    { kind: "message", index: 1, quote: "Merging it." },
                  ],
                },
              ],
            },
          };
        return onCheck() === "defer"
          ? { status: "deferred" }
          : { status: "answered", value: { schemaVersion: 1, verdict: "violation" } };
      } finally {
        inFlight -= 1;
      }
    };
  }

  it("finishes a turn with two suspected violations on a host that admits one call at a time", async () => {
    const { idle, root } = await unchecked();
    const result = await runOwnerRuleTurnRejudgeCycle(idle, {
      ask: oneAtATime(),
      rules: async () => rules,
    });
    expect(result).toEqual({ status: "judged", turnKey: "t1" });
    expect(
      (await readTurnJudgments(root, now)).find((entry) => entry.turnKey === "t1"),
    ).toMatchObject({
      status: "judged",
      violations: [{ quote: "Now the diffs." }, { quote: "Merging it." }],
    });
  });

  it("spends no attempt on a call the host held back, and moves on after two judgments that failed", async () => {
    const { idle, root } = await unchecked();
    const held = { ask: oneAtATime(() => "defer"), rules: async () => rules };
    expect(await runOwnerRuleTurnRejudgeCycle(idle, held)).toEqual({
      status: "deferred",
      turnKey: "t1",
    });
    expect(
      (await readTurnJudgments(root, now)).find((entry) => entry.turnKey === "t1"),
    ).not.toHaveProperty("residentAttempts");
    const failing = {
      ask: (async () => ({ status: "failed" })) as OwnerRuleTurnResidentAsk,
      rules: async () => rules,
    };
    expect(await runOwnerRuleTurnRejudgeCycle(idle, failing)).toEqual({
      status: "deferred",
      turnKey: "t1",
    });
    expect(await runOwnerRuleTurnRejudgeCycle(idle, failing)).toEqual({
      status: "deferred",
      turnKey: "t1",
    });
    // The first turn has spent its attempts and waits for its session; the next one is judged.
    expect(await runOwnerRuleTurnRejudgeCycle(idle, failing)).toEqual({
      status: "deferred",
      turnKey: "t2",
    });
    expect(
      (await readTurnJudgments(root, now)).find((entry) => entry.turnKey === "t1"),
    ).toMatchObject({
      status: "unchecked",
      residentAttempts: 2,
    });
  });
});
