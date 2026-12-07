import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { TURN_PROMISE_REQUIREMENT, TURN_PROMISE_REQUIREMENT_ID } from "@lervo/repository-knowledge";

import type { InstructionCaptureContext } from "../src/instruction-capture-assessment.js";
import {
  runOwnerRuleTurnRejudgeCycle,
  type OwnerRuleTurnResidentAsk,
} from "../src/owner-rule-turn-rejudge-cycle.js";
import {
  readTurnJudgments,
  TURN_JUDGMENT_RECORD_PATH,
  writeTurnJudgments,
} from "../src/owner-rule-turn-judgments.js";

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

it("rests when no turn waits for a judgment", async () => {
  expect(await runOwnerRuleTurnRejudgeCycle(await context(false))).toEqual({ status: "idle" });
});

it("judges nothing over a record it cannot read, and leaves its bytes (ADR-0757)", async () => {
  const idle = await context(false);
  const file = resolve(idle.storage.paths.repositoryRoot, TURN_JUDGMENT_RECORD_PATH);
  await mkdir(resolve(file, ".."), { recursive: true });
  await writeFile(file, "{torn");
  const ask = vi.fn<OwnerRuleTurnResidentAsk>();
  expect(await runOwnerRuleTurnRejudgeCycle(idle, { ask })).toEqual({
    status: "judgments_unreadable",
  });
  expect(ask).not.toHaveBeenCalled();
  expect(await readFile(file, "utf8")).toBe("{torn");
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

  async function unchecked(live = false, agentId: string | null = null) {
    const idle = await context(live);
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
          agentId,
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
          agentId,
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

  it("judges an unchecked turn while another turn runs, one call at a time (ADR-0745)", async () => {
    const { idle: running, root } = await unchecked(true);
    const result = await runOwnerRuleTurnRejudgeCycle(running, {
      ask: oneAtATime(),
      rules: async () => rules,
    });
    expect(result).toEqual({ status: "judged", turnKey: "t1" });
    expect(
      (await readTurnJudgments(root, now)).find((entry) => entry.turnKey === "t1"),
    ).toMatchObject({ status: "judged", violations: [{ quote: "Now the diffs." }, {}] });
  });

  it("keeps the afterHold a second Stop wrote while it judged, and judges the turn in a later cycle", async () => {
    const { idle, root } = await unchecked();
    const [t1] = await readTurnJudgments(root, now);
    // A hold named t1, whose check of a violation had not finished.
    await writeTurnJudgments(
      root,
      [{ ...t1!, reason: "check_unfinished", held: true, heldBy: "t9" }],
      { now, waitMs: 1_000 },
    );
    const afterHold = { status: "judged" as const, violations: [] };
    const judging = oneAtATime();
    let stopped = false;
    const ask: OwnerRuleTurnResidentAsk = async (entry, call) => {
      if (!stopped) {
        stopped = true;
        // t9's second Stop records t1's correction while the resident's call runs.
        await writeTurnJudgments(root, [{ ...entry, afterHold }], {
          now,
          waitMs: 1_000,
          only: "afterHold",
        });
      }
      return judging(entry, call);
    };
    expect(await runOwnerRuleTurnRejudgeCycle(idle, { ask, rules: async () => rules })).toEqual({
      status: "deferred",
      turnKey: "t1",
    });
    const read = async () =>
      (await readTurnJudgments(root, now)).find((entry) => entry.turnKey === "t1");
    expect(await read()).toMatchObject({ status: "unchecked", heldBy: "t9", afterHold });
    expect(await read()).not.toHaveProperty("residentAttempts");
    expect(
      await runOwnerRuleTurnRejudgeCycle(idle, { ask: oneAtATime(), rules: async () => rules }),
    ).toEqual({ status: "judged", turnKey: "t1" });
    expect(await read()).toMatchObject({
      status: "judged",
      heldBy: "t9",
      afterHold,
      violations: [{ quote: "Now the diffs." }, { quote: "Merging it." }],
    });
  });

  it("records a judgment that finishes after its turn turned a day old", async () => {
    const { idle, root } = await unchecked();
    // The cycle starts 5 seconds before the turn reads as unjudged and ends 5 seconds after.
    let clock = new Date(now.getTime() + 24 * 60 * 60 * 1000 - 5_000);
    const judging = oneAtATime();
    const ask: OwnerRuleTurnResidentAsk = async (entry, call) => {
      clock = new Date(now.getTime() + 24 * 60 * 60 * 1000 + 5_000);
      return judging(entry, call);
    };
    const late = { ...idle, now: () => clock };
    expect(await runOwnerRuleTurnRejudgeCycle(late, { ask, rules: async () => rules })).toEqual({
      status: "judged",
      turnKey: "t1",
    });
    expect(
      (await readTurnJudgments(root, clock)).find((entry) => entry.turnKey === "t1"),
    ).toMatchObject({ status: "judged", violations: [{ quote: "Now the diffs." }, {}] });
  });

  it("counts a judgment whose checks were held back only on the entry as it read it", async () => {
    const { idle, root } = await unchecked();
    const afterHold = { status: "judged" as const, violations: [] };
    const judging = oneAtATime(() => "defer");
    let stopped = false;
    const ask: OwnerRuleTurnResidentAsk = async (entry, call) => {
      if (!stopped) {
        stopped = true;
        // A second Stop records the turn's correction while the resident's judgment runs.
        await writeTurnJudgments(root, [{ ...entry, afterHold }], {
          now,
          waitMs: 1_000,
          only: "afterHold",
        });
      }
      return judging(entry, call);
    };
    expect(await runOwnerRuleTurnRejudgeCycle(idle, { ask, rules: async () => rules })).toEqual({
      status: "deferred",
      turnKey: "t1",
    });
    const t1 = (await readTurnJudgments(root, now)).find((entry) => entry.turnKey === "t1");
    expect(t1).toMatchObject({ status: "unchecked", afterHold });
    expect(t1).not.toHaveProperty("residentJudgeCalls");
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

  describe("an agent's promises (ADR-0747)", () => {
    const work = {
      itemId: "pli_a",
      title: "Add the two-session write to the acceptance tests",
      doneWhen: "A real run recorded",
      state: "yours",
    };
    const promiseCheck = (calls: { stage: string; request: unknown }[]) =>
      (async (_entry, call) => {
        calls.push(call);
        return {
          status: "answered",
          value: { schemaVersion: 1, kept: [0, 1], notJudgeable: [], violated: [] },
        };
      }) as OwnerRuleTurnResidentAsk;

    it("judges an agent's unchecked turn for promises against its records open when the turn ended", async () => {
      const { idle, root } = await unchecked(false, "agt_a");
      const calls: { stage: string; request: unknown }[] = [];
      const asked: [string, string][] = [];
      const result = await runOwnerRuleTurnRejudgeCycle(idle, {
        ask: promiseCheck(calls),
        rules: async () => rules,
        openWork: (agentId, endedAt) => {
          asked.push([agentId, endedAt]);
          return [work];
        },
      });
      expect(result).toEqual({ status: "judged", turnKey: "t1" });
      expect(asked).toEqual([["agt_a", now.toISOString()]]);
      expect(calls[0]!.request).toMatchObject({
        untrustedRules: [{ text: rules[0]!.text }, { text: TURN_PROMISE_REQUIREMENT.text }],
        untrustedTurn: { openWork: [work] },
      });
      expect(
        (await readTurnJudgments(root, now)).find((entry) => entry.turnKey === "t1")!.rules,
      ).toEqual([
        { ruleId: "rule_a", contentHash: "sha256:a", result: "kept" },
        {
          ruleId: TURN_PROMISE_REQUIREMENT_ID,
          contentHash: TURN_PROMISE_REQUIREMENT.contentHash,
          result: "kept",
        },
      ]);
    });

    it("makes no call while the agent's open records cannot be read", async () => {
      const { idle, root } = await unchecked(false, "agt_a");
      const calls: { stage: string; request: unknown }[] = [];
      const result = await runOwnerRuleTurnRejudgeCycle(idle, {
        ask: promiseCheck(calls),
        rules: async () => rules,
        openWork: () => {
          throw new Error("store locked");
        },
      });
      expect(result).toEqual({ status: "unavailable" });
      expect(calls).toEqual([]);
      expect(
        (await readTurnJudgments(root, now)).find((entry) => entry.turnKey === "t1"),
      ).toMatchObject({ status: "unchecked", reason: "timeout" });
    });

    it("gives no requirement where the repository keeps no work records", async () => {
      const { idle } = await unchecked(false, "agt_a");
      const calls: { stage: string; request: unknown }[] = [];
      await runOwnerRuleTurnRejudgeCycle(idle, {
        ask: promiseCheck(calls),
        rules: async () => rules,
        openWork: () => null,
      });
      expect((calls[0]!.request as { untrustedRules: unknown[] }).untrustedRules).toHaveLength(1);
    });
  });
});
