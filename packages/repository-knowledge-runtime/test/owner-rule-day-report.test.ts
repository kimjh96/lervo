import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  agentInstructionSubject,
  type KnowledgeRuleEnforcement,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  OWNER_RULE_REPORTS_DIRECTORY,
  ownerRuleDayReport,
  ownerRuleDayReportPath,
  ownerRuleReportDay,
  readOwnerRuleDayReport,
  type ReportedRule,
} from "../src/owner-rule-day-report.js";
import { runOwnerRuleDayReportCycle } from "../src/owner-rule-day-report-cycle.js";
import {
  recordOwnerRulePointResult,
  type OwnerRulePointResult,
} from "../src/owner-rule-point-results.js";
import {
  TURN_JUDGMENT_RECORD_PATH,
  writeTurnJudgments,
  type TurnJudgmentEntry,
} from "../src/owner-rule-turn-judgments.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const now = new Date("2026-12-07T03:00:00.000Z");
const hash = (letter: string) => `sha256:${letter.repeat(64)}`;

function entry(
  turnKey: string,
  at: string,
  rules: TurnJudgmentEntry["rules"],
  status: TurnJudgmentEntry["status"] = "judged",
): TurnJudgmentEntry {
  return {
    turnKey,
    at,
    updatedAt: at,
    agentId: "agt_noel",
    sessionDigest: "sha256:session",
    turnDigest: `sha256:${turnKey}`,
    provider: "claude",
    judge: null,
    status,
    rules,
    violations: [],
    transcript: null,
  };
}

const profile = (
  points: KnowledgeRuleEnforcement["points"],
  extra: Partial<KnowledgeRuleEnforcement> = {},
): KnowledgeRuleEnforcement => ({
  basedOn: hash("a"),
  points,
  none: null,
  noMechanism: [],
  by: "owner",
  evidenceRefs: [],
  decidedAt: "2026-12-06T00:00:00.000Z",
  ...extra,
});

const NO_SCOPE: ReportedRule["scope"] = { paths: [], roles: [], phases: [], actions: [] };

const rules: ReportedRule[] = [
  {
    ruleId: "rule_language",
    title: "Conversation language",
    state: "active",
    scope: NO_SCOPE,
    enforcement: profile([{ point: "turn_words", check: "the turn judge at Stop" }]),
  },
  {
    ruleId: "rule_product",
    title: "A product rule",
    state: "active",
    scope: NO_SCOPE,
    enforcement: profile([{ point: "review", check: "" }], { noMechanism: ["ci"] }),
  },
  {
    ruleId: "rule_watch",
    title: "Watching checks is allowed",
    state: "active",
    scope: NO_SCOPE,
    enforcement: profile([], { none: "permission" }),
  },
  {
    ruleId: "rule_reviews",
    title: "Reviews stay in the Lervo record",
    state: "active",
    scope: NO_SCOPE,
    enforcement: profile([{ point: "tool_call", check: "deny path ~/orca" }]),
  },
  {
    ruleId: "rule_codex",
    title: "Codex only reviews",
    state: "active",
    scope: NO_SCOPE,
    enforcement: profile([
      { point: "tool_call", check: "" },
      { point: "work_record", check: "deny codex_implementation" },
    ]),
  },
  {
    ruleId: "rule_moves",
    title: "A move check that names no denial",
    state: "active",
    scope: NO_SCOPE,
    enforcement: profile([{ point: "work_record", check: "assign checks the receiver" }]),
  },
  {
    ruleId: "rule_told",
    title: "Told at the call",
    state: "active",
    scope: NO_SCOPE,
    enforcement: profile([{ point: "tool_call", check: "before gh pr create" }]),
  },
  {
    ruleId: "rule_ci",
    title: "Pull request titles follow the convention",
    state: "active",
    scope: NO_SCOPE,
    enforcement: profile([
      { point: "ci", check: ".github/workflows/commit-convention.yml#commitlint (title)" },
      { point: "ci", check: "a check that names no job" },
    ]),
  },
  { ruleId: "rule_new", title: "A rule with no profile", state: "active", scope: NO_SCOPE },
  { ruleId: "rule_gone", title: "Superseded", state: "superseded", scope: NO_SCOPE },
  { ruleId: "rule_retired", title: "Retired", state: "retired", scope: NO_SCOPE },
];

const refused = (
  ruleId: string,
  at: string,
  check = "deny path ~/orca",
  point: OwnerRulePointResult["point"] = "tool_call",
  outcome: OwnerRulePointResult["outcome"] = "refused",
): OwnerRulePointResult => ({
  at,
  ruleId,
  point,
  outcome,
  check,
  provider: "claude",
  sessionDigest: hash("s"),
  agentId: "agt_noel",
});

const CI_CHECK = ".github/workflows/commit-convention.yml#commitlint (title)";

const result = (ruleId: string, value: TurnJudgmentEntry["rules"][number]["result"]) => ({
  ruleId,
  contentHash: hash("a"),
  result: value,
});

describe("the daily owner rule report (ADR-0743)", () => {
  it("counts the turn judge per rule over one UTC day and says what no record holds", () => {
    const entries = [
      // The day before and the day after are left out.
      entry("t0", "2026-12-05T23:59:59.000Z", [result("rule_language", "violated")]),
      entry("t1", "2026-12-06T00:00:00.000Z", [
        result("rule_language", "kept"),
        result("rule_new", "not_judgeable"),
      ]),
      entry("t2", "2026-12-06T13:43:00.000Z", [
        result("rule_language", "violated"),
        result("rule_gone", "kept"),
        result("rule_retired", "kept"),
      ]),
      entry("t3", "2026-12-06T23:59:59.999Z", [result("rule_language", "cleared")]),
      entry("t4", "2026-12-06T20:00:00.000Z", [result("rule_language", "unchecked")], "unchecked"),
      entry("t5", "2026-12-07T00:00:00.000Z", [result("rule_language", "kept")]),
    ];
    const report = ownerRuleDayReport({
      day: "2026-12-06",
      entries,
      rules,
      unreadable: ["rule_broken"],
      pointResults: {
        results: [
          refused("rule_reviews", "2026-12-06T01:00:00.000Z"),
          refused("rule_reviews", "2026-12-06T02:00:00.000Z"),
          // A refusal by a check the profile no longer names is not this point's.
          refused("rule_reviews", "2026-12-06T03:00:00.000Z", "deny path ~/old"),
          refused("rule_told", "2026-12-06T04:00:00.000Z", "before gh pr create"),
          refused(
            "rule_codex",
            "2026-12-06T05:00:00.000Z",
            "deny codex_implementation",
            "work_record",
          ),
          // A move refusal is counted at its own point, never at the rule's tool_call point.
          refused("rule_codex", "2026-12-06T06:00:00.000Z", "deny codex_implementation"),
          ...(["kept", "kept", "violated"] as const).map((outcome) =>
            refused(
              "rule_codex",
              "2026-12-06T07:00:00.000Z",
              "deny codex_implementation",
              "work_record",
              outcome,
            ),
          ),
          // Each outcome is counted apart, and only at the point that recorded it.
          ...(["kept", "violated", "violated"] as const).map((outcome) =>
            refused("rule_product", "2026-12-06T08:00:00.000Z", "", "review", outcome),
          ),
          refused("rule_product", "2026-12-06T08:00:00.000Z", "", "ci", "violated"),
          ...(["kept", "kept", "violated", "refused"] as const).map((outcome) =>
            refused("rule_ci", "2026-12-06T09:00:00.000Z", CI_CHECK, "ci", outcome),
          ),
          refused("rule_ci", "2026-12-06T09:00:00.000Z", "a check that names no job", "ci", "kept"),
        ],
        skipped: 1,
      },
      now,
    });
    expect(report).toMatchObject({
      day: "2026-12-06",
      from: "2026-12-06T00:00:00.000Z",
      to: "2026-12-07T00:00:00.000Z",
      turns: { judged: 3, unchecked: 1, pending: 0, unjudged: 0 },
      unreadable: ["rule_broken"],
      escalation: [],
      pointResults: { status: "read", skipped: 1 },
    });
    const row = (ruleId: string) => report.rules.find((item) => item.ruleId === ruleId);
    expect(row("rule_language")).toMatchObject({
      inForce: true,
      unenforced: null,
      points: [{ point: "turn_words", counted: true, note: null }],
      turnJudge: { given: 4, checked: 3, kept: 1, violated: 1, cleared: 1, unchecked: 1 },
    });
    // A review point counts the verdicts that named the rule kept and violated.
    expect(row("rule_product")).toMatchObject({
      unenforced: "review_only",
      noMechanism: ["ci"],
      points: [
        {
          point: "review",
          counted: false,
          kept: 1,
          violated: 2,
          note: "counts the verdicts that name the rule",
        },
      ],
      turnJudge: { given: 0 },
    });
    // A ci point counts its jobs; one that names no job reads none, and says so rather than zero.
    expect(row("rule_ci")?.points).toEqual([
      {
        point: "ci",
        check: CI_CHECK,
        counted: false,
        kept: 2,
        violated: 1,
        note: "CI jobs are read when the resident writes the day's report",
      },
      {
        point: "ci",
        check: "a check that names no job",
        counted: false,
        note: "names no workflow job, so Lervo reads no result for it",
      },
    ]);
    // A denial counts the calls it refused; a check that only delivers the rule refuses none.
    expect(row("rule_reviews")).toMatchObject({
      unenforced: null,
      points: [
        {
          point: "tool_call",
          counted: false,
          refused: 2,
          note: "allowed calls are not counted",
        },
      ],
    });
    // A move denial counts the moves it refused, from the same record.
    expect(row("rule_codex")?.points).toEqual([
      {
        point: "tool_call",
        check: "",
        counted: false,
        note: "delivers the rule at the call; no call is refused",
      },
      {
        point: "work_record",
        check: "deny codex_implementation",
        counted: false,
        refused: 1,
        kept: 2,
        note: null,
      },
    ]);
    expect(row("rule_moves")?.points).toEqual([
      {
        point: "work_record",
        check: "assign checks the receiver",
        counted: false,
        note: "names no move denial; no move is checked",
      },
    ]);
    expect(row("rule_told")?.points).toEqual([
      {
        point: "tool_call",
        check: "before gh pr create",
        counted: false,
        note: "delivers the rule at the call; no call is refused",
      },
    ]);
    expect(row("rule_watch")).toMatchObject({ points: [], none: "permission", unenforced: null });
    expect(row("rule_new")).toMatchObject({
      points: null,
      unenforced: "no_profile",
      turnJudge: { given: 1, not_judgeable: 1, checked: 0 },
    });
    // A rule no longer in force still shows what the day judged against it.
    expect(row("rule_gone")).toMatchObject({ inForce: false, title: null, turnJudge: { kept: 1 } });
    expect(row("rule_retired")).toMatchObject({
      inForce: false,
      title: null,
      turnJudge: { kept: 1 },
    });
  });

  it("shows a rule whose profile leaves a scope action with no point as scope_uncovered (ADR-0852)", () => {
    const words = profile([{ point: "turn_words", check: "the turn that reports a fix" }]);
    const row = (actions: ReportedRule["scope"]["actions"]) =>
      ownerRuleDayReport({
        day: "2026-12-06",
        entries: [],
        rules: [
          {
            ruleId: "rule_edit",
            title: "Fix where the invariant lives",
            state: "active",
            scope: { ...NO_SCOPE, actions },
            enforcement: words,
          },
        ],
        unreadable: [],
        pointResults: "unreadable",
        now,
      }).rules.find((entry) => entry.ruleId === "rule_edit")?.unenforced;
    // The same profile is shown as checked for the actions its point sees, and as
    // scope_uncovered once the scope names an action it does not (review of #1931).
    expect(row(["assign"])).toBeNull();
    expect(row(["assign", "edit"])).toBe("scope_uncovered");
  });

  it("never shows a count of results it could not read", () => {
    const report = ownerRuleDayReport({
      day: "2026-12-06",
      entries: [],
      rules,
      unreadable: [],
      pointResults: "unreadable",
      now,
    });
    expect(report.pointResults).toEqual({ status: "unreadable" });
    expect(report.rules.find((row) => row.ruleId === "rule_reviews")?.points).toEqual([
      {
        point: "tool_call",
        check: "deny path ~/orca",
        counted: false,
        refused: null,
        note: "results could not be read",
      },
    ]);
    expect(report.rules.find((row) => row.ruleId === "rule_codex")?.points?.[1]).toEqual({
      point: "work_record",
      check: "deny codex_implementation",
      counted: false,
      refused: null,
      kept: null,
      note: "results could not be read",
    });
    expect(report.rules.find((row) => row.ruleId === "rule_product")?.points).toEqual([
      {
        point: "review",
        check: "",
        counted: false,
        kept: null,
        violated: null,
        note: "results could not be read",
      },
    ]);
    expect(report.rules.find((row) => row.ruleId === "rule_ci")?.points?.[0]).toEqual({
      point: "ci",
      check: CI_CHECK,
      counted: false,
      kept: null,
      violated: null,
      note: "results could not be read",
    });
  });

  it("shows the ci counts as unread when the resident could not read the day's CI jobs", () => {
    const results = [refused("rule_ci", "2026-12-06T09:00:00.000Z", CI_CHECK, "ci", "kept")];
    const of = (ci: Parameters<typeof ownerRuleDayReport>[0]["ci"]) =>
      ownerRuleDayReport({
        day: "2026-12-06",
        entries: [],
        rules,
        unreadable: [],
        pointResults: { results, skipped: 0 },
        ci,
        now,
      });
    const unread = of({ status: "unreadable", reason: "GitHub could not be read through gh" });
    expect(unread.ci).toEqual({
      status: "unreadable",
      reason: "GitHub could not be read through gh",
    });
    expect(unread.rules.find((row) => row.ruleId === "rule_ci")?.points?.[0]).toEqual({
      point: "ci",
      check: CI_CHECK,
      counted: false,
      kept: null,
      violated: null,
      note: "CI jobs not read: GitHub could not be read through gh",
    });
    const read = of({ status: "read", results: 1, unresolved: [] });
    expect(read.ci).toEqual({ status: "read", results: 1, unresolved: [] });
    expect(read.rules.find((row) => row.ruleId === "rule_ci")?.points?.[0]).toMatchObject({
      kept: 1,
      violated: 0,
      note: null,
    });
    expect(of(undefined)).not.toHaveProperty("ci");
  });

  it("counts each agent's own instructions per agent, apart from the owner rules (ADR-0852)", () => {
    const own = (agentId: string, instructionId: string) =>
      agentInstructionSubject({
        agentId,
        displayName: agentId,
        instructionId,
        kind: "habit",
        text: "Keep it.",
      }).ruleId;
    const [first, second, others] = [
      own("agt_noel", "ain_1"),
      own("agt_noel", "ain_2"),
      own("agt_juno", "ain_3"),
    ];
    type Value = TurnJudgmentEntry["rules"][number]["result"];
    const turn = (hour: number, agentId: string | null, given: [string, Value][]) => ({
      ...entry(
        `t${hour}`,
        `2026-12-06T${String(hour).padStart(2, "0")}:00:00.000Z`,
        given.map(([ruleId, value]) => result(ruleId, value)),
      ),
      agentId,
    });
    const report = ownerRuleDayReport({
      day: "2026-12-06",
      entries: [
        // One turn that broke two instructions is one broken turn.
        turn(1, "agt_noel", [
          [first, "violated"],
          [second, "violated"],
        ]),
        turn(2, "agt_noel", [
          [first, "violated"],
          [second, "kept"],
        ]),
        turn(3, "agt_noel", [
          [first, "cleared"],
          [second, "not_judgeable"],
          ["rule_language", "violated"],
        ]),
        // A turn that gave the judge no instruction is not among the turns given them.
        turn(4, "agt_noel", [["rule_language", "violated"]]),
        turn(5, "agt_juno", [[others, "kept"]]),
        ...[6, 7, 8, 9].map((hour) => turn(hour, null, [["rule_language", "kept"]])),
        // Whose turn this was could not be read, which is not a turn of no agent.
        { ...turn(10, null, []), status: "unchecked", reason: "agent_unreadable" },
      ],
      rules,
      unreadable: [],
      pointResults: { results: [], skipped: 0 },
      now,
    });
    const none = {
      given: 0,
      checked: 0,
      kept: 0,
      violated: 0,
      cleared: 0,
      not_judgeable: 0,
      unchecked: 0,
    };
    expect(report.instructions).toEqual({
      agents: [
        {
          agentId: "agt_juno",
          turns: 1,
          brokenTurns: 0,
          instructions: [
            { instructionId: "ain_3", turnJudge: { ...none, given: 1, checked: 1, kept: 1 } },
          ],
        },
        {
          agentId: "agt_noel",
          turns: 3,
          brokenTurns: 2,
          instructions: [
            {
              instructionId: "ain_1",
              turnJudge: { ...none, given: 3, checked: 3, violated: 2, cleared: 1 },
            },
            {
              instructionId: "ain_2",
              turnJudge: { ...none, given: 3, checked: 2, kept: 1, violated: 1, not_judgeable: 1 },
            },
          ],
        },
      ],
      turnsWithoutAgent: 4,
    });
    expect(report.rules.filter((row) => row.ruleId.startsWith("agent_instruction"))).toEqual([]);
    expect(report.rules.find((row) => row.ruleId === "rule_language")?.turnJudge).toMatchObject({
      kept: 4,
      violated: 2,
    });
  });

  it("reads the previous UTC day by default and refuses a day that is not a date", () => {
    expect(ownerRuleReportDay(undefined, now)).toBe("2026-12-06");
    expect(ownerRuleReportDay("2026-11-30", now)).toBe("2026-11-30");
    expect(() => ownerRuleReportDay("2026-02-30", now)).toThrow("--day takes a UTC date");
    expect(() => ownerRuleReportDay("yesterday", now)).toThrow("--day takes a UTC date");
  });

  it("writes the previous day's report once, readable only by its owner", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-report-"));
    roots.push(root);
    await writeTurnJudgments(
      root,
      [entry("t1", "2026-12-06T10:00:00.000Z", [result("rule_language", "kept")])],
      { now, waitMs: 1000 },
    );
    await recordOwnerRulePointResult(root, refused("rule_reviews", "2026-12-06T09:00:00.000Z"));
    // A refusal of the report's own day only: today's is in tomorrow's report.
    await recordOwnerRulePointResult(root, refused("rule_reviews", "2026-12-07T01:00:00.000Z"));
    const read = vi.fn(async () => ({ rules, unreadable: [] }));
    expect(await runOwnerRuleDayReportCycle({ root, now, rules: read })).toEqual({
      status: "written",
      day: "2026-12-06",
      pruned: 0,
    });
    const path = ownerRuleDayReportPath(root, "2026-12-06");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const written = await readOwnerRuleDayReport(root, "2026-12-06");
    expect(written?.rules.find((row) => row.ruleId === "rule_language")?.turnJudge.kept).toBe(1);
    expect(written?.rules.find((row) => row.ruleId === "rule_reviews")?.points?.[0]?.refused).toBe(
      1,
    );
    const bytes = await readFile(path, "utf8");
    // A later cycle the same day leaves the report as it is and reads no store.
    expect(
      await runOwnerRuleDayReportCycle({
        root,
        now: new Date(now.getTime() + 3_600_000),
        rules: read,
      }),
    ).toEqual({ status: "present", day: "2026-12-06" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(await readFile(path, "utf8")).toBe(bytes);
  });

  it("waits for a check that may still finish late before it counts the day's actions (ADR-0855)", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-report-"));
    roots.push(root);
    await writeTurnJudgments(
      root,
      [entry("t1", "2026-12-06T10:00:00.000Z", [result("rule_language", "kept")])],
      { now, waitMs: 1000 },
    );
    const read = vi.fn(async () => ({ rules, unreadable: [] }));
    const actionChecks = vi.fn(async (window: { afterSeq: number }) => ({
      records: [
        {
          occurredAt: "2026-12-06T23:58:00.000Z",
          sessionDigest: "sha256:session",
          checkoutDigest: hash("c"),
          action: "commit",
          enforcementPoint: "provider_hook",
          outcome: "failed_open" as const,
          failedOpenCause: "deadline" as const,
          lateOutcome: null,
          checkId: "chk_1",
        },
        {
          occurredAt: "2026-12-07T00:01:00.000Z",
          sessionDigest: "sha256:session",
          checkoutDigest: hash("c"),
          action: "commit",
          enforcementPoint: "provider_hook",
          outcome: "failed_open" as const,
          failedOpenCause: "deadline" as const,
          lateOutcome: "held" as const,
          checkId: "chk_1",
        },
      ],
      afterSeq: window.afterSeq,
      throughSeq: 2,
    }));
    const early = new Date("2026-12-07T00:05:00.000Z");
    expect(
      await runOwnerRuleDayReportCycle({ root, now: early, rules: read, actionChecks }),
    ).toEqual({ status: "waiting", day: "2026-12-06", until: "2026-12-07T00:10:00.000Z" });
    expect(read).not.toHaveBeenCalled();
    expect(actionChecks).not.toHaveBeenCalled();
    expect(await readOwnerRuleDayReport(root, "2026-12-06")).toBeNull();

    const ci = vi.fn(async () => ({ status: "read" as const, results: 0, unresolved: [] }));
    const cost = {
      calls: { status: "absent" as const },
      usage: { status: "read" as const, afterSeq: 0, throughSeq: 9 },
      agents: [],
    };
    const judgmentCost = vi.fn(async () => cost);
    expect(
      await runOwnerRuleDayReportCycle({
        root,
        now,
        rules: read,
        ci,
        actionChecks,
        judgmentCost,
      }),
    ).toEqual({
      status: "written",
      day: "2026-12-06",
      pruned: 0,
    });
    // The CI results come first: a cycle that waits for them has scanned nothing (ADR-0959).
    expect(ci.mock.invocationCallOrder[0]).toBeLessThan(actionChecks.mock.invocationCallOrder[0]!);
    expect(actionChecks).toHaveBeenCalledWith({
      from: "2026-12-05T23:50:00.000Z",
      to: "2026-12-07T00:10:00.000Z",
      afterSeq: 0,
    });
    expect(judgmentCost).toHaveBeenCalledWith("2026-12-06", [
      expect.objectContaining({ turnKey: "t1" }),
    ]);
    const written = await readOwnerRuleDayReport(root, "2026-12-06");
    expect(written?.judgmentCost).toEqual(cost);
    expect(written?.actionChecks).toMatchObject({
      status: "read",
      throughSeq: 2,
      agents: [
        {
          agentId: "agt_noel",
          actions: 1,
          decidedInTime: 0,
          missed: 1,
          late: { allowed: 0, held: 1, unidentified: 0 },
          neverFinished: 0,
        },
      ],
    });
  });

  it("records the day's CI results for the rules in force before it counts them", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-report-"));
    roots.push(root);
    await writeTurnJudgments(root, [], { now, waitMs: 1000 });
    const ci = vi.fn(async (day: string, given: readonly ReportedRule[]) => {
      await recordOwnerRulePointResult(
        root,
        refused("rule_ci", `${day}T09:00:00.000Z`, CI_CHECK, "ci", "violated"),
      );
      expect(given.map((rule) => rule.ruleId)).not.toContain("rule_gone");
      expect(given.map((rule) => rule.ruleId)).not.toContain("rule_retired");
      return { status: "read" as const, results: 1, unresolved: [] };
    });
    await runOwnerRuleDayReportCycle({
      root,
      now,
      rules: async () => ({ rules, unreadable: [] }),
      ci,
    });
    expect(ci).toHaveBeenCalledWith("2026-12-06", expect.any(Array));
    const written = await readOwnerRuleDayReport(root, "2026-12-06");
    expect(written?.ci).toEqual({ status: "read", results: 1, unresolved: [] });
    expect(written?.rules.find((row) => row.ruleId === "rule_ci")?.points?.[0]).toMatchObject({
      kept: 0,
      violated: 1,
      note: null,
    });
  });

  it("scans and writes nothing while the day's CI runs are still being read (ADR-0959)", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-report-"));
    roots.push(root);
    await writeTurnJudgments(root, [], { now, waitMs: 1000 });
    const actionChecks = vi.fn();
    const judgmentCost = vi.fn();
    expect(
      await runOwnerRuleDayReportCycle({
        root,
        now,
        rules: async () => ({ rules, unreadable: [] }),
        ci: async () => ({ status: "waiting" }),
        actionChecks,
        judgmentCost,
      }),
    ).toEqual({ status: "waiting_for_ci", day: "2026-12-06" });
    expect(actionChecks).not.toHaveBeenCalled();
    expect(judgmentCost).not.toHaveBeenCalled();
    expect(await readOwnerRuleDayReport(root, "2026-12-06")).toBeNull();
  });

  it("writes the report with the ci counts unread when the CI read throws", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-report-"));
    roots.push(root);
    await writeTurnJudgments(root, [], { now, waitMs: 1000 });
    await runOwnerRuleDayReportCycle({
      root,
      now,
      rules: async () => ({ rules, unreadable: [] }),
      ci: async () => {
        throw new Error("gh: token for github.com is invalid");
      },
    });
    const written = await readOwnerRuleDayReport(root, "2026-12-06");
    expect(written?.ci).toEqual({
      status: "unreadable",
      reason: "ci_read_failed: the CI read failed",
    });
    expect(written?.rules.find((row) => row.ruleId === "rule_ci")?.points?.[0]).toMatchObject({
      kept: null,
      violated: null,
    });
  });

  it("writes nothing when the store cannot be read, so the next cycle tries again", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-report-"));
    roots.push(root);
    await expect(
      runOwnerRuleDayReportCycle({
        root,
        now,
        rules: async () => {
          throw new Error("store unreadable");
        },
      }),
    ).rejects.toThrow("store unreadable");
    expect(await readOwnerRuleDayReport(root, "2026-12-06")).toBeNull();
  });

  it("writes no report over a judgment record it cannot read, and writes it once the record reads (ADR-0757)", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-report-"));
    roots.push(root);
    const file = resolve(root, TURN_JUDGMENT_RECORD_PATH);
    await mkdir(resolve(file, ".."), { recursive: true });
    await writeFile(file, "{torn");
    const read = async () => ({ rules, unreadable: [] });
    // No report is written, so GitHub is not read for one either.
    const ci = vi.fn(async () => ({ status: "read" as const, results: 0, unresolved: [] }));
    expect(await runOwnerRuleDayReportCycle({ root, now, rules: read, ci })).toEqual({
      status: "judgments_unreadable",
      day: "2026-12-06",
    });
    expect(ci).not.toHaveBeenCalled();
    expect(await readOwnerRuleDayReport(root, "2026-12-06")).toBeNull();
    await rm(file);
    await writeTurnJudgments(
      root,
      [entry("t1", "2026-12-06T10:00:00.000Z", [result("rule_language", "kept")])],
      { now, waitMs: 1000 },
    );
    expect(await runOwnerRuleDayReportCycle({ root, now, rules: read })).toMatchObject({
      status: "written",
    });
    const written = await readOwnerRuleDayReport(root, "2026-12-06");
    expect(written?.rules.find((row) => row.ruleId === "rule_language")?.turnJudge.kept).toBe(1);
  });

  it("keeps the last 90 days of reports and leaves other files alone", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-report-"));
    roots.push(root);
    const directory = resolve(root, OWNER_RULE_REPORTS_DIRECTORY);
    await mkdir(directory, { recursive: true });
    // 2026-12-06 is the newest day, so 2026-09-08 is the oldest of the 90 kept.
    for (const name of ["2026-09-07.json", "2026-09-08.json", "notes.txt", "2020-01-01.json.tmp"])
      await writeFile(resolve(directory, name), "{}");
    expect(
      await runOwnerRuleDayReportCycle({
        root,
        now,
        rules: async () => ({ rules, unreadable: [] }),
      }),
    ).toEqual({ status: "written", day: "2026-12-06", pruned: 1 });
    expect((await readdir(directory)).sort()).toEqual([
      "2020-01-01.json.tmp",
      "2026-09-08.json",
      "2026-12-06.json",
      "notes.txt",
    ]);
  });

  it("refuses a report file that is not the named day's", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-report-"));
    roots.push(root);
    await runOwnerRuleDayReportCycle({ root, now, rules: async () => ({ rules, unreadable: [] }) });
    const path = ownerRuleDayReportPath(root, "2026-12-06");
    const report = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify({ ...report, day: "2026-12-05" }));
    await expect(readOwnerRuleDayReport(root, "2026-12-06")).rejects.toThrow("not one Lervo wrote");
  });
});
