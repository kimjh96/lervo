import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { KnowledgeRuleEnforcement } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  OWNER_RULE_REPORTS_DIRECTORY,
  ownerRuleDayReport,
  ownerRuleDayReportPath,
  ownerRuleReportDay,
  readOwnerRuleDayReport,
  runOwnerRuleDayReportCycle,
  type ReportedRule,
} from "../src/owner-rule-day-report.js";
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

const rules: ReportedRule[] = [
  {
    ruleId: "rule_language",
    title: "Conversation language",
    state: "active",
    enforcement: profile([{ point: "turn_words", check: "the turn judge at Stop" }]),
  },
  {
    ruleId: "rule_product",
    title: "A product rule",
    state: "active",
    enforcement: profile([{ point: "review", check: "" }], { noMechanism: ["ci"] }),
  },
  {
    ruleId: "rule_watch",
    title: "Watching checks is allowed",
    state: "active",
    enforcement: profile([], { none: "permission" }),
  },
  {
    ruleId: "rule_reviews",
    title: "Reviews stay in the Lervo record",
    state: "active",
    enforcement: profile([{ point: "tool_call", check: "deny github_review" }]),
  },
  {
    ruleId: "rule_codex",
    title: "Codex only reviews",
    state: "active",
    enforcement: profile([
      { point: "tool_call", check: "" },
      { point: "work_record", check: "deny codex_implementation" },
    ]),
  },
  {
    ruleId: "rule_moves",
    title: "A move check that names no denial",
    state: "active",
    enforcement: profile([{ point: "work_record", check: "assign checks the receiver" }]),
  },
  {
    ruleId: "rule_told",
    title: "Told at the call",
    state: "active",
    enforcement: profile([{ point: "tool_call", check: "before gh pr create" }]),
  },
  { ruleId: "rule_new", title: "A rule with no profile", state: "active" },
  { ruleId: "rule_gone", title: "Superseded", state: "superseded" },
  { ruleId: "rule_retired", title: "Retired", state: "retired" },
];

const refused = (
  ruleId: string,
  at: string,
  check = "deny github_review",
  point: OwnerRulePointResult["point"] = "tool_call",
): OwnerRulePointResult => ({
  at,
  ruleId,
  point,
  outcome: "refused",
  check,
  provider: "claude",
  sessionDigest: hash("s"),
  agentId: "agt_noel",
});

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
          refused("rule_reviews", "2026-12-06T03:00:00.000Z", "deny pull_request_title"),
          refused("rule_told", "2026-12-06T04:00:00.000Z", "before gh pr create"),
          refused(
            "rule_codex",
            "2026-12-06T05:00:00.000Z",
            "deny codex_implementation",
            "work_record",
          ),
          // A move refusal is counted at its own point, never at the rule's tool_call point.
          refused("rule_codex", "2026-12-06T06:00:00.000Z", "deny codex_implementation"),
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
    // A review verdict and a check run are not in a record Lervo keeps, so no count is shown.
    expect(row("rule_product")).toMatchObject({
      unenforced: "review_only",
      noMechanism: ["ci"],
      points: [{ point: "review", counted: false, note: expect.stringContaining("not recorded") }],
      turnJudge: { given: 0 },
    });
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
        note: "allowed moves are not counted",
      },
    ]);
    expect(row("rule_moves")?.points).toEqual([
      {
        point: "work_record",
        check: "assign checks the receiver",
        counted: false,
        note: "names no move denial; no move is refused",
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

  it("never shows a count of refusals it could not read", () => {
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
        check: "deny github_review",
        counted: false,
        refused: null,
        note: "refusals could not be read",
      },
    ]);
    expect(report.rules.find((row) => row.ruleId === "rule_codex")?.points?.[1]).toEqual({
      point: "work_record",
      check: "deny codex_implementation",
      counted: false,
      refused: null,
      note: "refusals could not be read",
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
    expect(await runOwnerRuleDayReportCycle({ root, now, rules: read })).toEqual({
      status: "judgments_unreadable",
      day: "2026-12-06",
    });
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
