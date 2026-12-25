import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  agentInstructionSubject,
  TURN_PROMISE_REQUIREMENT,
  TURN_PROMISE_REQUIREMENT_ID,
} from "@lervo/repository-knowledge";

import type { InstructionCaptureContext } from "../src/instruction-capture-assessment.js";
import {
  runOwnerRuleTurnRejudgeCycle,
  type OwnerRuleTurnResidentAsk,
} from "../src/owner-rule-turn-rejudge-cycle.js";
import {
  readTurnJudgments,
  TURN_JUDGMENT_RECORD_PATH,
  TurnJudgmentRecordUnreadableError,
  writeTurnJudgments,
  type TurnJudgmentEntry,
} from "../src/owner-rule-turn-judgments.js";
import { readSendBackRecord } from "../src/owner-rule-send-back-store.js";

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

  async function unchecked(
    live = false,
    agentId: string | null = null,
    session: TurnJudgmentEntry["session"] = undefined,
  ) {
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
          ...(session === undefined ? {} : { session }),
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

  it("sends back what it confirms in a turn its Stop left unchecked, quoting the rule (ADR-0854)", async () => {
    const session = { id: "session-1", conversationId: null };
    const { idle, root } = await unchecked(false, null, session);
    await runOwnerRuleTurnRejudgeCycle(idle, { ask: oneAtATime(), rules: async () => rules });
    const [entry] = await readTurnJudgments(root, now);
    const record = await readSendBackRecord(root, {
      provider: "claude",
      providerSessionId: "session-1",
    });
    expect(record?.sendBacks).toMatchObject([
      {
        source: "turn_judgment",
        ruleId: "rule_a",
        rule: "Owner rule rule_a: # Korean All language is Korean.",
        quote: "Now the diffs.",
        path: entry!.transcript!.path,
        turn: { key: "t1", part: "turn" },
        outcome: "pending",
      },
    ]);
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

  it("settles a turn whose words cannot be read without a call, and reaches the next (ADR-0852)", async () => {
    const { idle, root } = await unchecked();
    const [t1] = await readTurnJudgments(root, now);
    const gone = { path: resolve(root, "gone.jsonl"), start: 0, end: 10 };
    await writeTurnJudgments(root, [{ ...t1!, transcript: gone }], { now, waitMs: 1_000 });
    const calls: string[] = [];
    const ask: OwnerRuleTurnResidentAsk = async (entry, call) => {
      calls.push(entry.turnKey);
      return oneAtATime(() => "answer")(entry, call);
    };
    const run = () => runOwnerRuleTurnRejudgeCycle(idle, { ask, rules: async () => rules });
    const settled = { status: "unreadable", turnKey: "t1", failed: false, code: null };
    expect(await run()).toEqual(settled);
    expect(await run()).toEqual(settled);
    expect(calls).toEqual([]);
    expect(
      (await readTurnJudgments(root, now)).find((entry) => entry.turnKey === "t1"),
    ).toMatchObject({
      status: "unchecked",
      reason: "transcript_unreadable",
      residentAttempts: 2,
      judge: null,
      transcript: gone,
    });
    // Past its attempts, the turn is not tried again and the next one is judged.
    expect(await run()).toEqual({ status: "judged", turnKey: "t2" });
    expect(new Set(calls)).toEqual(new Set(["t2"]));
  });

  it("judges no turn whose agent no Stop could read, and reaches the next (ADR-0852)", async () => {
    const { idle, root } = await unchecked();
    const [t1] = await readTurnJudgments(root, now);
    const unread = { ...t1!, reason: "agent_unreadable" as const };
    await writeTurnJudgments(root, [unread], { now, waitMs: 1_000 });
    const run = () =>
      runOwnerRuleTurnRejudgeCycle(idle, { ask: oneAtATime(), rules: async () => rules });
    expect(await run()).toEqual({ status: "judged", turnKey: "t2" });
    expect(await run()).toEqual({ status: "idle" });
    const kept = async () =>
      (await readTurnJudgments(root, now)).find((entry) => entry.turnKey === "t1");
    expect(await kept()).toEqual(unread);
    // One that names its agent is judged as that agent's.
    await writeTurnJudgments(root, [{ ...unread, agentId: "agt_a" }], { now, waitMs: 1_000 });
    expect(
      await runOwnerRuleTurnRejudgeCycle(idle, {
        ask: oneAtATime(),
        rules: async () => rules,
        instructions: async () => [],
      }),
    ).toEqual({ status: "judged", turnKey: "t1" });
  });

  it("writes no unreadable outcome over an entry a Stop changed meanwhile (ADR-0852)", async () => {
    const { idle, root } = await unchecked();
    const [t1] = await readTurnJudgments(root, now);
    const gone = { path: resolve(root, "gone.jsonl"), start: 0, end: 10 };
    await writeTurnJudgments(root, [{ ...t1!, transcript: gone }], { now, waitMs: 1_000 });
    const [read] = await readTurnJudgments(root, now);
    // The session's `Stop` records its own outcome after the cycle read the record.
    const stopped = {
      ...read!,
      reason: "budget" as const,
      updatedAt: new Date(now.getTime() + 1_000).toISOString(),
    };
    const result = await runOwnerRuleTurnRejudgeCycle(idle, {
      ask: oneAtATime(() => "answer"),
      rules: async () => {
        await writeTurnJudgments(root, [stopped], { now, waitMs: 1_000 });
        return rules;
      },
    });
    expect(result).toEqual({ status: "unreadable", turnKey: "t1", failed: false, code: null });
    const kept = (await readTurnJudgments(root, now)).find((entry) => entry.turnKey === "t1");
    expect(kept).toEqual(stopped);
    expect(kept).not.toHaveProperty("residentAttempts");
  });

  describe("a held turn's correction its second Stop left unchecked (ADR-0764)", () => {
    const confirmed = (index: number, quote: string) => ({
      ruleId: "rule_a",
      kind: "message" as const,
      index,
      quote,
      judgmentDigest: "sha256:j",
      checkDigest: "sha256:c",
    });

    /** t1 broke rule_a; t9's first Stop held for it, and its second Stop could not finish. */
    async function heldCorrection(
      t9: (stretch: {
        path: string;
        start: number;
        end: number;
      }) => Partial<TurnJudgmentEntry> = () => ({}),
      t1: Partial<TurnJudgmentEntry> = {},
    ) {
      const idle = await context(false);
      const root = idle.storage.paths.repositoryRoot;
      const path = resolve(root, "session.jsonl");
      const lines = [assistant("m1", "Now the diffs."), assistant("m2", "Merging it.")];
      await writeFile(path, `${lines.join("\n")}\n`);
      const end = (await readFile(path)).length;
      const entry = (turnKey: string, at: Date): TurnJudgmentEntry => ({
        turnKey,
        at: at.toISOString(),
        updatedAt: now.toISOString(),
        agentId: null,
        sessionDigest: "s",
        turnDigest: `d-${turnKey}`,
        provider: "claude",
        judge: null,
        status: "judged",
        rules: [],
        violations: [],
        transcript: { path, start: 0, end: 0 },
      });
      const stretch = { path, start: 0, end };
      await writeTurnJudgments(
        root,
        [
          {
            ...entry("t1", new Date(now.getTime() - 60_000)),
            violations: [confirmed(0, "Earlier words.")],
            heldBy: "t9",
            afterHold: { status: "unchecked", reason: "timeout", violations: [], by: "t9" },
            ...t1,
          },
          {
            ...entry("t9", now),
            held: true,
            afterHold: {
              status: "unchecked",
              reason: "timeout",
              violations: [],
              transcript: stretch,
              at: now.toISOString(),
            },
            ...t9(stretch),
          },
        ],
        { now, waitMs: 1_000 },
      );
      const read = async (turnKey: string) =>
        (await readTurnJudgments(root, now)).find((item) => item.turnKey === turnKey)!;
      return { idle, root, stretch, read };
    }

    /** A judgment that finds every rule kept. */
    const keptAll: OwnerRuleTurnResidentAsk = async () => ({
      status: "answered",
      value: { schemaVersion: 1, kept: [0], notJudgeable: [], violated: [] },
    });

    it("judges it again and writes it onto the held turn and the entry its hold named", async () => {
      const { idle, stretch, read } = await heldCorrection();
      const also: (readonly string[] | undefined)[] = [];
      const result = await runOwnerRuleTurnRejudgeCycle(idle, {
        ask: oneAtATime(),
        rules: async (_root, _entry, named) => {
          also.push(named);
          return rules;
        },
        instructions: async (_root, _entry, named) => {
          also.push(named);
          return [];
        },
      });
      expect(result).toEqual({ status: "judged", turnKey: "t9" });
      // The rules the hold named are judged beside the turn's own, an instruction as an owner rule.
      expect(also).toEqual([["rule_a"], ["rule_a"]]);
      const words = [{ quote: "Now the diffs." }, { quote: "Merging it." }];
      const t9 = await read("t9");
      expect(t9.afterHold).toMatchObject({
        status: "judged",
        transcript: stretch,
        at: now.toISOString(),
        violations: words,
      });
      expect(t9.afterHold).not.toHaveProperty("reason");
      const t1 = await read("t1");
      expect(t1.afterHold).toMatchObject({ status: "judged", by: "t9", violations: words });
      expect(t1.afterHold).not.toHaveProperty("reason");
      expect(await runOwnerRuleTurnRejudgeCycle(idle, { ask: oneAtATime() })).toEqual({
        status: "idle",
      });
    });

    it("judges no correction of a turn whose agent no Stop could read (ADR-0852)", async () => {
      const options = { ask: keptAll, rules: async () => rules };
      const atSecond = await heldCorrection((transcript) => ({
        afterHold: {
          status: "unchecked",
          reason: "agent_unreadable",
          violations: [],
          transcript,
          at: now.toISOString(),
        },
      }));
      expect(await runOwnerRuleTurnRejudgeCycle(atSecond.idle, options)).toEqual({
        status: "idle",
      });
      const atFirst = await heldCorrection(() => ({
        status: "unchecked",
        reason: "agent_unreadable",
      }));
      expect(await runOwnerRuleTurnRejudgeCycle(atFirst.idle, options)).toEqual({ status: "idle" });
    });

    it("writes onto an entry its hold named only what breaks that entry's rules", async () => {
      const { idle, read } = await heldCorrection();
      const other = { ruleId: "rule_b", contentHash: "sha256:b", text: "Owner rule rule_b:\n# B" };
      // The judgment finds the turn's words break rule_b, which t1 did not break, and keep rule_a.
      const judging = oneAtATime();
      const ask: OwnerRuleTurnResidentAsk = async (entry, call) => {
        const answer = await judging(entry, call);
        return call.stage === "judge" && answer.status === "answered"
          ? { ...answer, value: { ...(answer.value as object), kept: [1] } }
          : answer;
      };
      expect(
        await runOwnerRuleTurnRejudgeCycle(idle, { ask, rules: async () => [other, ...rules] }),
      ).toEqual({ status: "judged", turnKey: "t9" });
      expect((await read("t9")).afterHold).toMatchObject({
        status: "judged",
        violations: [{ ruleId: "rule_b" }, { ruleId: "rule_b" }],
      });
      expect((await read("t1")).afterHold).toEqual({ status: "judged", violations: [], by: "t9" });
    });

    it("keeps a violation an earlier judgment of the correction confirmed", async () => {
      const kept = confirmed(1, "Merging it.");
      const { idle, stretch, read } = await heldCorrection((transcript) => ({
        afterHold: {
          status: "unchecked",
          reason: "check_unfinished",
          violations: [kept],
          heldBy: "t10",
          transcript,
          at: now.toISOString(),
        },
      }));
      expect(
        await runOwnerRuleTurnRejudgeCycle(idle, { ask: keptAll, rules: async () => rules }),
      ).toEqual({ status: "judged", turnKey: "t9" });
      expect((await read("t9")).afterHold).toEqual({
        status: "judged",
        violations: [kept],
        heldBy: "t10",
        transcript: stretch,
        at: now.toISOString(),
      });
      expect((await read("t1")).afterHold).toEqual({ status: "judged", violations: [], by: "t9" });
    });

    it("judges a held turn's own unchecked judgment before its correction", async () => {
      const { idle, read } = await heldCorrection((transcript) => ({
        status: "unchecked",
        reason: "timeout",
        transcript,
      }));
      const options = { ask: keptAll, rules: async () => rules };
      expect(await runOwnerRuleTurnRejudgeCycle(idle, options)).toEqual({
        status: "judged",
        turnKey: "t9",
      });
      expect(await read("t9")).toMatchObject({
        status: "judged",
        afterHold: { status: "unchecked" },
      });
      expect(await runOwnerRuleTurnRejudgeCycle(idle, options)).toEqual({
        status: "judged",
        turnKey: "t9",
      });
      expect((await read("t9")).afterHold).toMatchObject({ status: "judged" });
    });

    it("counts only the judge call when the host held its checks back", async () => {
      const { idle, read } = await heldCorrection();
      const before = await read("t9");
      // The host held back the judgment itself: nothing ran, and nothing is written.
      expect(
        await runOwnerRuleTurnRejudgeCycle(idle, {
          ask: async () => ({ status: "deferred" }),
          rules: async () => rules,
        }),
      ).toEqual({ status: "deferred", turnKey: "t9" });
      expect(await read("t9")).toEqual(before);
      expect(
        await runOwnerRuleTurnRejudgeCycle(idle, {
          ask: oneAtATime(() => "defer"),
          rules: async () => rules,
        }),
      ).toEqual({ status: "deferred", turnKey: "t9" });
      const t9 = await read("t9");
      expect(t9.afterHold).toMatchObject({ status: "unchecked", residentJudgeCalls: 1 });
      expect(t9.afterHold).not.toHaveProperty("residentAttempts");
      expect((await read("t1")).afterHold).toEqual({
        status: "unchecked",
        reason: "timeout",
        violations: [],
        by: "t9",
      });
    });

    it("names why the host held it back, so a drain waits before it asks again (ADR-0773)", async () => {
      const { idle, read } = await heldCorrection();
      const before = await read("t9");
      expect(
        await runOwnerRuleTurnRejudgeCycle(idle, {
          ask: async () => ({ status: "deferred", hold: "knowledge_foreground_yield" }),
          rules: async () => rules,
        }),
      ).toEqual({ status: "deferred", turnKey: "t9", hold: "knowledge_foreground_yield" });
      expect(await read("t9")).toEqual(before);
    });

    it("leaves it unchecked, visibly, after two judgments that failed", async () => {
      // The second Stop finished t1's rules, and not the turn's own.
      const t1Judged = { status: "judged" as const, violations: [], by: "t9" };
      const { idle, read } = await heldCorrection(undefined, { afterHold: t1Judged });
      const failing = {
        ask: (async () => ({ status: "failed" })) as OwnerRuleTurnResidentAsk,
        rules: async () => rules,
      };
      for (const attempts of [1, 2]) {
        expect(await runOwnerRuleTurnRejudgeCycle(idle, failing)).toEqual({
          status: "deferred",
          turnKey: "t9",
        });
        expect((await read("t9")).afterHold).toMatchObject({
          status: "unchecked",
          residentAttempts: attempts,
        });
      }
      expect(await runOwnerRuleTurnRejudgeCycle(idle, failing)).toEqual({ status: "idle" });
      expect((await read("t1")).afterHold).toEqual(t1Judged);
    });

    it("judges an agent's promise its hold named against the records open at its second Stop", async () => {
      const secondStop = "2026-12-06T12:05:00.000Z";
      const { idle, read } = await heldCorrection(
        (transcript) => ({
          agentId: "agt_a",
          rules: [{ ruleId: "rule_a", contentHash: "sha256:a", result: "kept" }],
          afterHold: {
            status: "unchecked",
            reason: "timeout",
            violations: [],
            transcript,
            at: secondStop,
          },
        }),
        {
          violations: [{ ...confirmed(0, "I will add it."), ruleId: TURN_PROMISE_REQUIREMENT_ID }],
        },
      );
      const asked: [string, string][] = [];
      const requests: unknown[] = [];
      const result = await runOwnerRuleTurnRejudgeCycle(idle, {
        ask: async (_entry, call) => {
          requests.push(call.request);
          return {
            status: "answered",
            value: { schemaVersion: 1, kept: [0, 1], notJudgeable: [], violated: [] },
          };
        },
        rules: async () => rules,
        openWork: (agentId, endedAt) => {
          asked.push([agentId, endedAt]);
          return [];
        },
      });
      expect(result).toEqual({ status: "judged", turnKey: "t9" });
      expect(asked).toEqual([["agt_a", secondStop]]);
      expect(requests[0]).toMatchObject({
        untrustedRules: [{ text: rules[0]!.text }, { text: TURN_PROMISE_REQUIREMENT.text }],
      });
      expect((await read("t1")).afterHold).toMatchObject({ status: "judged", violations: [] });
    });

    it("writes nothing when a Stop changed an entry it speaks for while it judged", async () => {
      const { idle, root, read } = await heldCorrection();
      let stopped = false;
      const ask: OwnerRuleTurnResidentAsk = async (entry, call) => {
        if (!stopped) {
          stopped = true;
          // Another writer records t1 again while the resident's call runs.
          const t1 = await read("t1");
          await writeTurnJudgments(root, [{ ...t1, updatedAt: "2026-12-06T12:00:01.000Z" }], {
            now,
            waitMs: 1_000,
          });
        }
        return keptAll(entry, call);
      };
      expect(await runOwnerRuleTurnRejudgeCycle(idle, { ask, rules: async () => rules })).toEqual({
        status: "deferred",
        turnKey: "t9",
      });
      expect((await read("t9")).afterHold).toMatchObject({ status: "unchecked" });
      expect((await read("t9")).afterHold).not.toHaveProperty("residentAttempts");
      expect((await read("t1")).afterHold).toMatchObject({ status: "unchecked" });
    });

    it("writes over no record that stopped reading while it judged (ADR-0757)", async () => {
      const { idle, root } = await heldCorrection();
      const file = resolve(root, TURN_JUDGMENT_RECORD_PATH);
      const ask: OwnerRuleTurnResidentAsk = async (entry, call) => {
        await writeFile(file, "{torn");
        return keptAll(entry, call);
      };
      await expect(
        runOwnerRuleTurnRejudgeCycle(idle, { ask, rules: async () => rules }),
      ).rejects.toBeInstanceOf(TurnJudgmentRecordUnreadableError);
      expect(await readFile(file, "utf8")).toBe("{torn");
    });

    it("settles a correction whose words cannot be read on the held turn and its named entry (ADR-0852)", async () => {
      const gone = { path: "/nonexistent/lervo-gone.jsonl", start: 0, end: 10 };
      const { idle, read } = await heldCorrection((stretch) => ({
        afterHold: {
          status: "unchecked",
          reason: "timeout",
          violations: [],
          transcript: { ...stretch, path: gone.path },
          at: now.toISOString(),
        },
      }));
      const calls: string[] = [];
      const result = await runOwnerRuleTurnRejudgeCycle(idle, {
        ask: async (entry, call) => {
          calls.push(entry.turnKey);
          return keptAll(entry, call);
        },
        rules: async () => rules,
      });
      expect(result).toEqual({ status: "unreadable", turnKey: "t9", failed: false, code: null });
      expect(calls).toEqual([]);
      expect((await read("t9")).afterHold).toMatchObject({
        status: "unchecked",
        reason: "transcript_unreadable",
        residentAttempts: 1,
      });
      expect((await read("t1")).afterHold).toMatchObject({
        status: "unchecked",
        reason: "transcript_unreadable",
        by: "t9",
      });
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
        instructions: async () => [],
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
        instructions: async () => [],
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
        instructions: async () => [],
        openWork: () => null,
      });
      expect((calls[0]!.request as { untrustedRules: unknown[] }).untrustedRules).toHaveLength(1);
    });
  });

  describe("the agent's own instructions (ADR-0852, section 3)", () => {
    const own = agentInstructionSubject({
      agentId: "agt_a",
      displayName: "Juno",
      instructionId: "ain_1",
      kind: "habit",
      text: "Never say a merge is under way.",
    });

    it("judges a turn against them beside the rules, and sends back a message that broke one", async () => {
      const { idle, root } = await unchecked(false, "agt_a", {
        id: "session-1",
        conversationId: null,
      });
      const asked: unknown[] = [];
      const given: string[][] = [];
      const result = await runOwnerRuleTurnRejudgeCycle(idle, {
        ask: async (_entry, { stage, request }) => {
          if (stage === "check")
            return { status: "answered", value: { schemaVersion: 1, verdict: "violation" } };
          given.push(
            (request as unknown as { untrustedRules: { text: string }[] }).untrustedRules.map(
              (rule) => rule.text,
            ),
          );
          const violations = [{ kind: "message", index: 1, quote: "Merging it." }];
          return {
            status: "answered",
            value: {
              schemaVersion: 1,
              kept: [0],
              notJudgeable: [],
              violated: [{ rule: 1, violations }],
            },
          };
        },
        rules: async () => rules,
        instructions: async (from, entry, also) => {
          asked.push([from, entry.agentId, also]);
          return [own];
        },
        openWork: () => null,
      });
      expect(result).toEqual({ status: "judged", turnKey: "t1" });
      expect(asked).toEqual([[root, "agt_a", []]]);
      expect(given).toEqual([[rules[0]!.text, own.text]]);
      const entry = (await readTurnJudgments(root, now)).find((item) => item.turnKey === "t1")!;
      expect(entry.rules).toEqual([
        { ruleId: "rule_a", contentHash: "sha256:a", result: "kept" },
        { ruleId: own.ruleId, contentHash: own.contentHash, result: "violated" },
      ]);
      const record = await readSendBackRecord(root, {
        provider: "claude",
        providerSessionId: "session-1",
      });
      expect(record?.sendBacks).toMatchObject([{ ruleId: own.ruleId, quote: "Merging it." }]);
    });

    it("judges nothing while they cannot be read, and leaves the turn for a later cycle", async () => {
      const { idle, root } = await unchecked(false, "agt_a");
      const ask = vi.fn<OwnerRuleTurnResidentAsk>();
      const result = await runOwnerRuleTurnRejudgeCycle(idle, {
        ask,
        rules: async () => rules,
        instructions: async () => {
          throw new Error("registry");
        },
        openWork: () => null,
      });
      expect(result).toEqual({ status: "unavailable" });
      expect(ask).not.toHaveBeenCalled();
      expect(
        (await readTurnJudgments(root, now)).find((entry) => entry.turnKey === "t1"),
      ).toMatchObject({ status: "unchecked", reason: "timeout" });
    });
  });
});
