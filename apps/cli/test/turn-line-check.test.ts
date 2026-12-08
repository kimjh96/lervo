// ADR-0744, "A line check at the next tool call": a tool hook starts a detached check of the words
// written since the last one and never waits for it; the next tool hook denies its call for what a
// finished check confirmed, quoting it, once.
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { sha256 } from "@lervo/repository-knowledge";

import {
  readTurnLineChecks,
  updateTurnLineChecks,
  type OwnerRuleRepeat,
  type TurnJudgmentEntry,
  type TurnLineCheck,
} from "@lervo/repository-knowledge-runtime";

import {
  formatRuleViolations,
  ruleViolationsReport,
} from "../src/knowledge-rule-violations-command.js";
import {
  armedLineCheckRules,
  turnLineCheckBeforeTool,
  TURN_LINE_CHECK_COMMAND,
  TURN_LINE_CHECK_DENY_WITHIN_MS,
  type TurnLineCheckToolPorts,
} from "../src/turn-line-check-tool.js";
import { lineCheckCounts, violationLineCheck } from "../src/rule-violations-line-checks.js";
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
  let armedReads = 0;
  const tool: TurnLineCheckToolPorts = {
    agent: async () => "agt_noel",
    armedRules: async () => {
      armedReads += 1;
      return options.armed ?? [LANGUAGE.ruleId];
    },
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
  /** One tool call's hook, timed; `waiting` stands for the hook's second. */
  const call = async (waiting?: () => boolean) => {
    const started = performance.now();
    const denial = await turnLineCheckBeforeTool(
      waiting === undefined ? input : { ...input, waiting },
      tool,
    );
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
  /** Writes `check` into the record as another process would. */
  const add = (check: TurnLineCheck) =>
    updateTurnLineChecks(
      stop.root,
      (current) => ({ checks: [...current, check], result: undefined }),
      { now, waitMs: 1_000 },
    );
  return {
    ...stop,
    tool,
    worker,
    launches,
    call,
    work,
    checks,
    add,
    armedReads: () => armedReads,
  };
}

/** A judged check that found "Now the diffs." in session-1's turn, finished at `updatedAt`. */
function found(
  checkId: string,
  options: { sessionDigest?: string; startedAt?: Date; updatedAt?: Date } = {},
): TurnLineCheck {
  return {
    checkId,
    sessionDigest: options.sessionDigest ?? sha256("session-1"),
    agentId: "agt_noel",
    ruleIds: [LANGUAGE.ruleId],
    startedAt: (options.startedAt ?? now).toISOString(),
    updatedAt: (options.updatedAt ?? now).toISOString(),
    status: "judged",
    turnKey: "turn-1",
    transcript: { start: 0, end: 1 },
    violations: [{ ruleId: LANGUAGE.ruleId, kind: "message", index: 0, quote: "Now the diffs." }],
  };
}

const minutes = (count: number) => new Date(now.getTime() - count * 60_000);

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

  it("marks no finding once the hook stopped waiting, so the next call is denied for it", async () => {
    const test = await lineCheck({ lines: [] });
    await test.add(found("lck_found"));
    const update = test.tool.update;
    let writes = 0;
    test.tool.update = (async (...args: Parameters<typeof update>) => {
      writes += 1;
      return update(...args);
    }) as typeof update;
    // The hook's second ran out before the record's lock was free: no mark is written at all, so a
    // process that exits next leaves none behind.
    expect((await test.call(() => false)).denial).toBeNull();
    expect(writes).toBe(1);
    expect((await test.checks())[0]!.deniedAt).toBeUndefined();
    test.tool.update = update;
    expect((await test.call()).denial).toContain('"Now the diffs."');
    expect((await test.call()).denial).toBeNull();
  });

  it("takes back a mark written after the hook stopped waiting, so the next call is denied", async () => {
    const test = await lineCheck({ lines: [] });
    await test.add(found("lck_found"));
    let waiting = true;
    const update = test.tool.update;
    let writes = 0;
    // The second runs out while the mark is written: the first write lands, then the wait ends.
    test.tool.update = (async (...args: Parameters<typeof update>) => {
      const result = await update(...args);
      writes += 1;
      if (writes === 1) waiting = false;
      return result;
    }) as typeof update;
    expect((await test.call(() => waiting)).denial).toBeNull();
    expect(writes).toBe(2);
    expect((await test.checks())[0]!.deniedAt).toBeUndefined();
    test.tool.update = update;
    expect((await test.call()).denial).toContain('"Now the diffs."');
    expect((await test.checks())[0]!.deniedAt).toBe(now.toISOString());
  });

  it("keeps another session's mark of the same instant when it takes back its own", async () => {
    const test = await lineCheck({ lines: [] });
    await test.add(found("lck_found"));
    // Another session's hook denied its call for its own finding in the same millisecond.
    await test.add({
      ...found("lck_other", { sessionDigest: sha256("session-2") }),
      deniedAt: now.toISOString(),
    });
    let waiting = true;
    const update = test.tool.update;
    let writes = 0;
    test.tool.update = (async (...args: Parameters<typeof update>) => {
      const result = await update(...args);
      writes += 1;
      if (writes === 1) waiting = false;
      return result;
    }) as typeof update;
    expect((await test.call(() => waiting)).denial).toBeNull();
    const byId = new Map((await test.checks()).map((check) => [check.checkId, check]));
    expect(byId.get("lck_found")!.deniedAt).toBeUndefined();
    expect(byId.get("lck_other")!.deniedAt).toBe(now.toISOString());
  });

  it("denies nothing for a finding another hook marked between its read and its write", async () => {
    const test = await lineCheck({ lines: [] });
    await test.add(found("lck_found"));
    const update = test.tool.update;
    test.tool.update = (async (root, change, options) => {
      // Another tool hook of the session wins the lock first and denies its call for the finding.
      await update(
        root,
        (checks) => ({
          checks: checks.map((check) => ({ ...check, deniedAt: minutes(1).toISOString() })),
          result: undefined,
        }),
        options,
      );
      return update(root, change, options);
    }) as typeof update;
    expect((await test.call()).denial).toBeNull();
    expect((await test.checks())[0]!.deniedAt).toBe(minutes(1).toISOString());
  });

  it("denies a call only for its own session's finding of the last 30 minutes after it finished", async () => {
    const test = await lineCheck({ lines: [] });
    const window = TURN_LINE_CHECK_DENY_WITHIN_MS / 60_000;
    await test.add(found("lck_other_session", { sessionDigest: sha256("session-2") }));
    await test.add(
      found("lck_stale", { startedAt: minutes(window + 2), updatedAt: minutes(window + 1) }),
    );
    expect((await test.call()).denial).toBeNull();
    // Started before the window, finished inside it: the finish counts.
    await test.add(
      found("lck_late", { startedAt: minutes(window + 10), updatedAt: minutes(window - 1) }),
    );
    expect((await test.call()).denial).toContain('"Now the diffs."');
    const byId = new Map((await test.checks()).map((check) => [check.checkId, check]));
    expect(byId.get("lck_late")!.deniedAt).toBe(now.toISOString());
    expect(byId.get("lck_stale")!.deniedAt).toBeUndefined();
    expect(byId.get("lck_other_session")!.deniedAt).toBeUndefined();
  });

  it("reads no rules while the session's check still runs", async () => {
    const test = await lineCheck({ lines: [assistant("m1", "Now the diffs.")] });
    await test.call();
    expect(test.armedReads()).toBe(1);
    test.transcript.lines.push(assistant("m2", "More words."));
    await test.call();
    expect(test.armedReads()).toBe(1);
    expect(test.launches).toHaveLength(1);
  });

  it("arms only the agent's language rules at step 2 or higher, and reads them only then", async () => {
    const repeat = (agentId: string, ruleId: string, step: 1 | 2 | 3): OwnerRuleRepeat => ({
      agentId,
      ruleId,
      step,
      count: step + 1,
      turns: [],
    });
    const repeats = [
      repeat("agt_noel", LANGUAGE.ruleId, 2),
      repeat("agt_noel", OTHER.ruleId, 3),
      repeat("agt_noel", "rule_language_b", 1),
      repeat("agt_mira", "rule_language_c", 2),
    ];
    let reads = 0;
    const language = async () => {
      reads += 1;
      return [LANGUAGE.ruleId, "rule_language_b", "rule_language_c"];
    };
    expect(await armedLineCheckRules(repeats, "agt_noel", language)).toEqual([LANGUAGE.ruleId]);
    expect(await armedLineCheckRules(repeats, "agt_noel", async () => null)).toEqual([]);
    expect(await armedLineCheckRules(repeats.slice(2, 3), "agt_noel", language)).toEqual([]);
    expect(reads).toBe(1);
  });

  it("never writes over a check that read as ended while its worker judged", async () => {
    const test = await lineCheck({ lines: [assistant("m1", "Now the diffs.")] });
    await test.call();
    const update = test.worker.updateChecks;
    test.worker.updateChecks = (async (root, change, options) => {
      await update(
        root,
        (checks) => ({
          checks: checks.map((check) => ({
            ...check,
            status: "unchecked" as const,
            reason: "worker_ended" as const,
          })),
          result: undefined,
        }),
        options,
      );
      return update(root, change, options);
    }) as typeof update;
    expect(await test.work()).toBe(false);
    expect(await test.checks()).toMatchObject([
      { status: "unchecked", reason: "worker_ended", violations: [] },
    ]);
    expect((await test.call()).denial).toBeNull();
  });

  it("judges only the rules the check was started for", async () => {
    const test = await lineCheck({
      lines: [assistant("m1", "Now the diffs.")],
      armed: ["rule_language_not_in_force"],
    });
    await test.call();
    expect(await test.work()).toBe(true);
    expect(await test.checks()).toMatchObject([{ status: "judged", violations: [] }]);
    expect(test.calls).toEqual([]);
  });

  it("records a check whose calls failed, whose judgment is unchecked, or whose rules did not read as unchecked", async () => {
    const failing = await lineCheck({ lines: [assistant("m1", "Now the diffs.")] });
    failing.worker.openAsk = async () => {
      throw new Error("no judge");
    };
    await failing.call();
    await failing.work();
    expect(await failing.checks()).toMatchObject([
      { status: "unchecked", reason: "call_failed", violations: [] },
    ]);

    const unanswered = await lineCheck({ lines: [assistant("m1", "Now the diffs.")] });
    unanswered.worker.openAsk = async () => ({
      judge: { provider: "claude", model: "haiku" },
      ask: async () => ({ status: "failed", reason: "timeout" }),
    });
    await unanswered.call();
    await unanswered.work();
    const [unchecked] = await unanswered.checks();
    expect(unchecked).toMatchObject({ status: "unchecked", violations: [] });
    expect(unchecked!.reason).toEqual(expect.any(String));
    expect(unchecked!.turnKey).toEqual(expect.any(String));

    const unread = await lineCheck({ lines: [assistant("m1", "Now the diffs.")] });
    unread.worker.repositoryWide = async () => {
      throw new Error("store unreadable");
    };
    await unread.call();
    await unread.work();
    expect(await unread.checks()).toMatchObject([
      { status: "unchecked", reason: "rules_unreadable", violations: [] },
    ]);
    expect(unread.calls).toEqual([]);
    for (const test of [failing, unanswered, unread]) expect((await test.call()).denial).toBeNull();
  });

  it("leaves words no open turn or prompt names to Stop", async () => {
    const test = await lineCheck({ lines: [assistant("m1", "Now the diffs.")] });
    await test.call();
    test.closeMarker();
    expect(await test.work()).toBe(true);
    expect(await test.checks()).toMatchObject([
      { status: "unchecked", reason: "turn_unnamed", violations: [] },
    ]);
    expect(test.calls).toEqual([]);
  });

  it("shows only a judged check as a violation's line check", () => {
    const judged = found("lck_judged");
    const odd: TurnLineCheck = { ...found("lck_odd"), status: "unchecked", reason: "call_failed" };
    expect(violationLineCheck([odd], "turn-1", LANGUAGE.ruleId)).toBeNull();
    expect(violationLineCheck([odd, judged], "turn-1", LANGUAGE.ruleId)).toEqual({
      foundAt: now.toISOString(),
      deniedAt: null,
    });
    expect(lineCheckCounts([odd, judged], minutes(1), null)).toEqual({
      judged: 1,
      found: 1,
      denied: 0,
      running: 0,
      unchecked: { call_failed: 1 },
    });
  });
});
