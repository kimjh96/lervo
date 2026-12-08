// ADR-0744, "A line check at the next tool call": a tool hook starts a detached check of the words
// written since the last one and never waits for it; the next tool hook denies its call for what a
// finished check confirmed, quoting it, once.
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  readTurnLineChecks,
  updateTurnLineChecks,
  type TurnJudgmentEntry,
  type TurnLineCheck,
} from "@lervo/repository-knowledge-runtime";

import {
  formatRuleViolations,
  ruleViolationsReport,
} from "../src/knowledge-rule-violations-command.js";
import {
  turnLineCheckBeforeTool,
  TURN_LINE_CHECK_COMMAND,
  type TurnLineCheckToolPorts,
} from "../src/turn-line-check-tool.js";
import { runTurnLineCheck, type TurnLineCheckWorkerPorts } from "../src/turn-line-check-worker.js";

import {
  assistant,
  LANGUAGE,
  now,
  OTHER,
  removeRoots,
  setUp,
  transcripts,
} from "./turn-judgment-fixture.js";

afterEach(removeRoots);

async function lineCheck(options: { lines: string[]; armed?: string[] }) {
  const stop = await setUp({ lines: options.lines });
  const path = resolve(stop.root, "session.jsonl");
  const launches: (readonly string[])[] = [];
  const tool: TurnLineCheckToolPorts = {
    agent: async () => "agt_noel",
    armedRules: async () => options.armed ?? [LANGUAGE.ruleId],
    read: readTurnLineChecks,
    update: updateTurnLineChecks,
    transcriptEnd: async (at) => transcripts.get(at)?.length ?? null,
    launch: async (_root, args) => {
      launches.push(args);
      return true;
    },
    now: () => now,
  };
  const worker: TurnLineCheckWorkerPorts = {
    ...stop.ports,
    repositoryWide: async () => [LANGUAGE, OTHER],
    readChecks: readTurnLineChecks,
    updateChecks: updateTurnLineChecks,
  };
  const input = {
    evidenceRoot: stop.root,
    executionRoot: stop.root,
    provider: "claude" as const,
    providerSessionId: "session-1",
    transcriptPath: path,
  };
  /** One tool call's hook, timed. */
  const call = async () => {
    const started = performance.now();
    const denial = await turnLineCheckBeforeTool(input, tool);
    return { denial, ms: performance.now() - started };
  };
  /** Runs the worker the last launch named, as the detached process would. */
  const work = async () => {
    const args = launches.at(-1)!;
    expect(args[0]).toBe(TURN_LINE_CHECK_COMMAND);
    return runTurnLineCheck(
      {
        evidenceRoot: stop.root,
        executionRoot: stop.root,
        checkId: args[1]!,
        provider: "claude",
        providerSessionId: args[3]!,
        transcriptPath: args[4]!,
      },
      worker,
    );
  };
  const checks = async () => {
    const record = await readTurnLineChecks(stop.root, now);
    if (record.status !== "read") throw new Error("unreadable");
    return record.checks;
  };
  return { ...stop, tool, worker, launches, call, work, checks };
}

describe("the line check at the next tool call (ADR-0744)", () => {
  it("denies the next tool call after a confirmed non-Korean line, quoting it, once", async () => {
    const test = await lineCheck({ lines: [assistant("m1", "Now the diffs.")] });
    const first = await test.call();
    expect(first.denial).toBeNull();
    expect(test.launches).toHaveLength(1);
    expect(await test.checks()).toMatchObject([{ status: "running", ruleIds: [LANGUAGE.ruleId] }]);

    expect(await test.work()).toBe(true);
    const [judged] = await test.checks();
    expect(judged).toMatchObject({
      status: "judged",
      transcript: { start: 0, end: 1 },
      violations: [{ ruleId: LANGUAGE.ruleId, kind: "message", index: 0, quote: "Now the diffs." }],
    });
    expect(judged!.turnKey).toEqual(expect.any(String));
    // The same two calls a turn judgment makes, against the language rule alone.
    expect(test.calls).toEqual(["judge", "check"]);

    const second = await test.call();
    expect(second.denial).toContain('"Now the diffs."');
    expect(second.denial).toContain(LANGUAGE.ruleId);
    expect(second.denial).toContain("stays as written");
    expect((await test.checks())[0]!.deniedAt).toBe(now.toISOString());

    // The same line denies no second call, and no words since start no new check.
    const third = await test.call();
    expect(third.denial).toBeNull();
    expect(test.launches).toHaveLength(1);
    for (const { ms } of [first, second, third]) expect(ms).toBeLessThan(3_000);
  });

  it("lets the call run after a Korean line, judging only the words since the last check", async () => {
    const test = await lineCheck({ lines: [assistant("m1", "Now the diffs.")] });
    await test.call();
    await test.work();
    expect((await test.call()).denial).not.toBeNull();
    // A Korean line after it: a new check judges only that line.
    test.transcript.lines.push(assistant("m2", "변경을 확인했어요."));
    expect((await test.call()).denial).toBeNull();
    expect(test.launches).toHaveLength(2);
    await test.work();
    const [, later] = await test.checks();
    expect(later).toMatchObject({
      status: "judged",
      transcript: { start: 1, end: 2 },
      violations: [],
    });
    expect((await test.call()).denial).toBeNull();
  });

  it("never waits for a check: a judgment that never answers leaves the call running at once", async () => {
    const test = await lineCheck({ lines: [assistant("m1", "Now the diffs.")] });
    test.worker.openAsk = async () => ({
      judge: { provider: "claude", model: "haiku" },
      ask: () => new Promise(() => undefined),
    });
    const first = await test.call();
    // The worker would run in its own process; it is started and left running here.
    void test.work();
    const second = await test.call();
    expect(first.denial).toBeNull();
    expect(second.denial).toBeNull();
    expect(first.ms + second.ms).toBeLessThan(3_000);
    // One check at a time per session: the running one starts no other.
    expect(test.launches).toHaveLength(1);
  });

  it("starts no check for an agent with no language rule at step 2", async () => {
    const test = await lineCheck({ lines: [assistant("m1", "Now the diffs.")], armed: [] });
    expect((await test.call()).denial).toBeNull();
    expect(test.launches).toEqual([]);
    expect(await test.checks()).toEqual([]);
  });

  it("records a check that could not start, or whose worker ended, as unchecked, never as kept", async () => {
    const test = await lineCheck({ lines: [assistant("m1", "Now the diffs.")] });
    test.tool.launch = async () => false;
    await test.call();
    expect(await test.checks()).toMatchObject([{ status: "unchecked", reason: "launch_failed" }]);

    const later = new Date(now.getTime() + 91_000);
    const running: TurnLineCheck = {
      checkId: "lck_ended",
      sessionDigest: "sha256:other",
      agentId: "agt_noel",
      ruleIds: [LANGUAGE.ruleId],
      startedAt: now.toISOString(),
      updatedAt: now.toISOString(),
      status: "running",
      turnKey: null,
      transcript: null,
      violations: [],
    };
    await updateTurnLineChecks(
      test.root,
      (checks) => ({ checks: [...checks, running], result: undefined }),
      { now, waitMs: 1_000 },
    );
    const record = await readTurnLineChecks(test.root, later);
    expect(record.status === "read" && record.checks.at(-1)).toMatchObject({
      status: "unchecked",
      reason: "worker_ended",
    });
  });

  it("shows in the violations report which break a line check found and the call it denied", async () => {
    const test = await lineCheck({ lines: [assistant("m1", "Now the diffs.")] });
    await test.call();
    await test.work();
    await test.call();
    const [check] = await test.checks();
    const entry: TurnJudgmentEntry = {
      turnKey: check!.turnKey!,
      at: now.toISOString(),
      updatedAt: now.toISOString(),
      agentId: "agt_noel",
      sessionDigest: check!.sessionDigest,
      turnDigest: "sha256:turn",
      provider: "claude",
      judge: { provider: "claude", model: "haiku" },
      status: "judged",
      rules: [{ ruleId: LANGUAGE.ruleId, result: "violated", contentHash: LANGUAGE.contentHash }],
      violations: [
        {
          ruleId: LANGUAGE.ruleId,
          kind: "message",
          index: 0,
          quote: "Now the diffs.",
          judgmentDigest: "sha256:judgment",
          checkDigest: "sha256:check",
        },
      ],
      transcript: { path: resolve(test.root, "session.jsonl"), start: 0, end: 1 },
    };
    const report = ruleViolationsReport({
      entries: [entry],
      unrecorded: 0,
      since: new Date(now.getTime() - 3_600_000),
      agentId: null,
      now,
      countedRules: [LANGUAGE.ruleId],
      lineChecks: await test.checks(),
    });
    expect(report.lineChecks).toEqual({
      judged: 1,
      found: 1,
      denied: 1,
      running: 0,
      unchecked: {},
    });
    expect(report.violations).toEqual([
      expect.objectContaining({
        counted: true,
        lineCheck: { foundAt: now.toISOString(), deniedAt: now.toISOString() },
      }),
    ]);
    expect(formatRuleViolations(report)).toContain(
      `(counted, not held; found at a line check ${now.toISOString()}, call denied ${now.toISOString()})`,
    );
    expect(formatRuleViolations(report)).toContain(
      "Line checks (ADR-0744): 1 judged, 1 found a break, 1 denied a call",
    );
    // A report whose line checks were not read says so instead of showing none.
    const unread = ruleViolationsReport({
      entries: [entry],
      unrecorded: 0,
      since: now,
      agentId: null,
      now,
      countedRules: null,
      lineChecks: "unreadable",
    });
    expect(unread.lineChecks).toBe("unreadable");
    expect(unread.violations[0]!.lineCheck).toBeNull();
    expect(formatRuleViolations(unread)).toContain("The line check record could not be read");
  });
});
