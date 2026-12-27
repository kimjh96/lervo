import { describe, expect, it } from "vitest";

import { uncheckedCorrections, type TurnJudgmentEntry } from "@lervo/repository-knowledge-runtime";

import { formatOperatingAttention } from "../src/operating-attention-format.js";
import { ownerRuleViolatedItems } from "../src/owner-rule-violated-attention.js";
import { ruleComplianceUncheckedItems } from "../src/turn-judgment-attention.js";
import { violationsSince } from "../src/knowledge-rule-violations-command.js";
import { formatRuleViolations, ruleViolationsReport } from "../src/rule-violations-report.js";

const now = new Date("2026-12-06T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
const violation = (quote: string) => ({
  ruleId: "rule_c57d",
  kind: "message" as const,
  index: 0,
  quote,
  judgmentDigest: "sha256:j",
  checkDigest: "sha256:c",
});
function entry(overrides: Partial<TurnJudgmentEntry>): TurnJudgmentEntry {
  return {
    turnKey: Math.random().toString(16),
    at: hoursAgo(1),
    updatedAt: hoursAgo(1),
    agentId: "agt_noel",
    sessionDigest: "sha256:s",
    turnDigest: "sha256:t",
    provider: "claude",
    judge: { provider: "claude", model: "haiku" },
    status: "judged",
    rules: [{ ruleId: "rule_c57d", contentHash: "sha256:r", result: "kept" }],
    violations: [],
    transcript: null,
    ...overrides,
  };
}

describe("turn judgment attention (ADR-0738)", () => {
  it("shows one item per agent and rule while the last day holds a confirmed violation", () => {
    const entries = [
      entry({ at: hoursAgo(30), violations: [violation("Too old.")] }),
      entry({
        at: hoursAgo(3),
        violations: [violation("Now the diffs.")],
        held: true,
        heldFor: ["rule_c57d"],
        afterHold: { status: "judged", violations: [] },
      }),
      entry({
        at: hoursAgo(1),
        violations: [violation("Merging.")],
        session: { id: "ses-noel", conversationId: "wsp_room" },
      }),
      entry({ at: hoursAgo(1), agentId: "agt_sena", violations: [violation("Closing.")] }),
    ];
    const items = ownerRuleViolatedItems(entries, now, [], { records: [], unreadable: 0 });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      kind: "owner_rule_violated",
      state: "observed",
      blocking: false,
      actionOwner: "agent",
      requiresUserAction: false,
      agentId: "agt_noel",
      ruleId: "rule_c57d",
      count: 2,
      firstAt: hoursAgo(3),
      newestAt: hoursAgo(1),
      newestQuote: "Merging.",
      sentBack: 1,
      putRight: 1,
      correctionUnchecked: 0,
    });
    // The newest quote names where its turn ran, or that its entry did not record it.
    expect(items[0]!.instruction).toContain(
      'the newest (session ses-noel, conversation wsp_room): "Merging."',
    );
    expect(items[1]!.instruction).toContain(
      'the newest (session and conversation not recorded): "Closing."',
    );
    // It clears once the last day holds none.
    expect(
      ownerRuleViolatedItems(entries, new Date(now.getTime() + 2 * 86_400_000), [], {
        records: [],
        unreadable: 0,
      }),
    ).toEqual([]);
  });

  it("names the newest quote's own session, never an older entry's", () => {
    const older = { id: "ses-old", conversationId: "wsp_old" };
    const items = ownerRuleViolatedItems(
      [
        entry({ at: hoursAgo(3), violations: [violation("Old words.")], session: older }),
        entry({
          at: hoursAgo(1),
          violations: [violation("New words.")],
          session: { id: "ses-new", conversationId: "wsp_new" },
        }),
        entry({
          at: hoursAgo(3),
          agentId: "agt_sena",
          violations: [violation("Recorded.")],
          session: older,
        }),
        entry({ at: hoursAgo(1), agentId: "agt_sena", violations: [violation("Unrecorded.")] }),
      ],
      now,
      [],
      { records: [], unreadable: 0 },
    );
    expect(items[0]!.instruction).toContain(
      'the newest (session ses-new, conversation wsp_new): "New words."',
    );
    // A newest entry that recorded no session says so; an older entry's session is not its own.
    expect(items[1]!.instruction).toContain(
      'the newest (session and conversation not recorded): "Unrecorded."',
    );
    for (const item of items) expect(item.instruction).not.toContain("ses-old");
  });

  it("counts turns not yet judged, unjudged, and unrecorded, and clears when there are none", () => {
    const words = { path: "/t.jsonl", start: 0, end: 10 };
    const items = ruleComplianceUncheckedItems(
      [
        entry({ status: "unchecked", reason: "budget", at: hoursAgo(2), transcript: words }),
        entry({ status: "unchecked", reason: "timeout", at: hoursAgo(1), transcript: words }),
        // A turn whose check did not finish is counted, with its confirmed violations kept.
        entry({ status: "unchecked", reason: "check_unfinished", at: hoursAgo(1) }),
        // Past its resident attempts: counted as unchecked, and no judgment waits for it.
        entry({
          status: "unchecked",
          reason: "transcript_unreadable",
          at: hoursAgo(5),
          transcript: words,
          residentAttempts: 2,
        }),
        entry({ status: "unjudged", reason: "timeout", at: hoursAgo(20) }),
        entry({}),
      ],
      [{ at: hoursAgo(1) }],
      now,
      { records: [], unreadable: 0 },
    );
    expect(items).toEqual([
      expect.objectContaining({
        kind: "rule_compliance_unchecked",
        unchecked: 4,
        unjudged: 1,
        unrecorded: 1,
        reasons: { budget: 1, timeout: 1, check_unfinished: 1, transcript_unreadable: 1 },
        correctionsUnchecked: 0,
        laterWordsUnchecked: 0,
        laterWords: [],
        corrections: [],
        oldestAt: hoursAgo(20),
        // The oldest turn the resident still has to judge, not the oldest of every kind, nor one
        // past its attempts or with no stretch to read (ADR-0852).
        oldestUncheckedAt: hoursAgo(2),
      }),
    ]);
    expect(items[0]!.instruction).toContain(
      "The oldest turn the knowledge resident still has to judge ended 2 h ago.",
    );
    expect(
      ruleComplianceUncheckedItems([entry({})], [], now, { records: [], unreadable: 0 }),
    ).toEqual([]);
  });

  it("counts a turn with its words that went unjudged in the last day, a day after it ended", () => {
    const words = { path: "/t.jsonl", start: 0, end: 10 };
    const items = ruleComplianceUncheckedItems(
      [
        // Ended 30 hours ago, so it went unjudged 6 hours ago.
        entry({ status: "unjudged", reason: "timeout", at: hoursAgo(30), transcript: words }),
        // Ended 50 hours ago, so it went unjudged 26 hours ago.
        entry({ status: "unjudged", reason: "timeout", at: hoursAgo(50), transcript: words }),
        // No range names its words, so it went unjudged when it ended: 30 hours ago, not 6.
        entry({ status: "unjudged", reason: "timeout", at: hoursAgo(30), transcript: null }),
        // Likewise, 3 hours ago.
        entry({ status: "unjudged", reason: "timeout", at: hoursAgo(3), transcript: null }),
      ],
      [],
      now,
      { records: [], unreadable: 0 },
    );
    expect(items).toEqual([
      expect.objectContaining({
        unchecked: 0,
        unjudged: 2,
        oldestAt: hoursAgo(30),
        oldestUncheckedAt: null,
      }),
    ]);
  });
});

describe("a held turn whose correction no judgment reached (ADR-0738)", () => {
  const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  const held = (overrides: Partial<TurnJudgmentEntry>) =>
    entry({
      violations: [violation("Now the diffs.")],
      held: true,
      heldFor: [violation("Now the diffs.").ruleId],
      ...overrides,
    });
  // Held for budget, for an unreadable transcript, and with no second `Stop` record although a
  // later turn of the session ended; one is put right, and one's later turn is still in its `Stop`.
  const entries = [
    held({
      at: hoursAgo(3),
      sessionDigest: "sha256:a",
      afterHold: { status: "unchecked", reason: "budget", violations: [] },
    }),
    held({
      at: hoursAgo(2),
      agentId: "agt_sena",
      sessionDigest: "sha256:b",
      afterHold: { status: "unchecked", reason: "transcript_unreadable", violations: [] },
    }),
    held({ at: hoursAgo(2), sessionDigest: "sha256:c" }),
    entry({ at: hoursAgo(1), sessionDigest: "sha256:c" }),
    held({
      at: hoursAgo(1),
      sessionDigest: "sha256:d",
      afterHold: { status: "judged", violations: [] },
    }),
    held({ at: minutesAgo(5), sessionDigest: "sha256:e" }),
    entry({ at: new Date(now.getTime() - 30_000).toISOString(), sessionDigest: "sha256:e" }),
  ];

  it("counts it apart from put right and names it with its reason in attention", () => {
    expect(ownerRuleViolatedItems(entries, now, [], { records: [], unreadable: 0 })).toEqual([
      expect.objectContaining({
        agentId: "agt_noel",
        sentBack: 4,
        putRight: 1,
        correctionUnchecked: 2,
      }),
      expect.objectContaining({
        agentId: "agt_sena",
        sentBack: 1,
        putRight: 0,
        correctionUnchecked: 1,
      }),
    ]);
    const [item] = ruleComplianceUncheckedItems(entries, [], now, { records: [], unreadable: 0 });
    expect(item).toMatchObject({
      unchecked: 0,
      correctionsUnchecked: 3,
      corrections: [
        {
          at: hoursAgo(2),
          agentId: "agt_sena",
          ruleIds: ["rule_c57d"],
          reason: "transcript_unreadable",
        },
        {
          at: hoursAgo(2),
          agentId: "agt_noel",
          ruleIds: ["rule_c57d"],
          reason: "after_hold_missed",
        },
        { at: hoursAgo(3), agentId: "agt_noel", ruleIds: ["rule_c57d"], reason: "budget" },
      ],
      oldestAt: hoursAgo(3),
    });
    expect(item!.instruction).toContain(`agt_noel at ${hoursAgo(3)} for rule_c57d: budget`);
    expect(item!.instruction).toContain("none counts as put right");
    // A day later it is gone, as unjudged turns are.
    expect(
      ruleComplianceUncheckedItems(entries, [], new Date(now.getTime() + 2 * 86_400_000), {
        records: [],
        unreadable: 0,
      }),
    ).toEqual([]);
  });

  it("names only the rules the hold named, and an earlier turn's when it named no own", () => {
    const missed: TurnJudgmentEntry["afterHold"] = {
      status: "unchecked",
      reason: "budget",
      violations: [],
    };
    const both = [violation("Now the diffs."), { ...violation("TODO."), ruleId: "rule_todo" }];
    const own = held({ violations: both, heldFor: ["rule_todo"], afterHold: missed });
    const correctionsOf = (items: TurnJudgmentEntry[]) =>
      ruleComplianceUncheckedItems(items, [], now, { records: [], unreadable: 0 })[0]!.corrections;
    expect(correctionsOf([own]).map((item) => item.ruleIds)).toEqual([["rule_todo"]]);
    // The turn broke a rule its hold did not name; it was held for what two earlier turns broke.
    const holder = held({ turnKey: "turn:holder", heldFor: [], afterHold: missed });
    const earlier = held({
      turnKey: "turn:earlier",
      heldBy: "turn:holder",
      violations: both,
      heldFor: ["rule_todo"],
      afterHold: { status: "judged", violations: [] },
    });
    const after = held({
      turnKey: "turn:after",
      afterHold: {
        status: "judged",
        violations: both,
        heldBy: "turn:holder",
        heldFor: ["rule_after"],
      },
    });
    expect(correctionsOf([holder, earlier, after]).map((item) => item.ruleIds)).toEqual([
      ["rule_after", "rule_todo"],
    ]);
    // An entry written before holds recorded their rules names every rule it broke.
    const { heldFor: _heldFor, ...before } = own;
    expect(correctionsOf([before]).map((item) => item.ruleIds)).toEqual([
      ["rule_c57d", "rule_todo"],
    ]);
  });

  it("waits for the second Stop of the turn that held an earlier entry", () => {
    // Turn B's first Stop held for A's violation; B's second Stop writes both `afterHold`s.
    const a = held({ turnKey: "turn:a", at: minutesAgo(8), heldBy: "turn:b" });
    const b = held({ turnKey: "turn:b", at: minutesAgo(3) });
    // B ended more than a minute after A, but B's second Stop may still be running.
    expect(uncheckedCorrections([a, b], now)).toEqual(new Map());
    // A later turn C ended more than a minute ago, so B's second Stop is over.
    const c = entry({ at: minutesAgo(2) });
    expect(uncheckedCorrections([a, b, c], now)).toEqual(
      new Map([
        [a, "after_hold_missed"],
        [b, "after_hold_missed"],
      ]),
    );
    // B's second Stop recorded B's `afterHold` and not A's.
    const judged = { ...b, afterHold: { status: "judged" as const, violations: [] } };
    expect(uncheckedCorrections([a, judged], now)).toEqual(new Map([[a, "after_hold_missed"]]));
    expect(
      uncheckedCorrections(
        [{ ...a, afterHold: { status: "judged", violations: [] } }, judged],
        now,
      ),
    ).toEqual(new Map());
    // A holding turn the record no longer holds leaves A's own end to go by.
    expect(uncheckedCorrections([a, c], now)).toEqual(new Map([[a, "after_hold_missed"]]));
  });

  it("names the reason beside each held violation in the violations report", () => {
    const report = ruleViolationsReport({
      entries,
      unrecorded: 0,
      since: new Date(hoursAgo(24)),
      agentId: null,
      now,
      countedRules: [],
      standing: () => "in_force",
    });
    expect(
      report.violations.map((item) => [item.at, item.putRight, item.correctionUnchecked]),
    ).toEqual([
      [hoursAgo(3), null, "budget"],
      [hoursAgo(2), null, "transcript_unreadable"],
      [hoursAgo(2), null, "after_hold_missed"],
      [hoursAgo(1), true, null],
      [minutesAgo(5), null, null],
    ]);
    const text = formatRuleViolations(report);
    expect(text).toContain('"Now the diffs." (held, correction not judged: budget)');
    expect(text).toContain('"Now the diffs." (held, correction not judged: transcript_unreadable)');
    // `--agent` still sees the later turn of another agent's session that tells the `Stop` passed.
    expect(
      ruleViolationsReport({
        entries,
        unrecorded: 0,
        since: new Date(hoursAgo(24)),
        agentId: "agt_sena",
        now,
        countedRules: [],
        standing: () => "in_force",
      }).violations.map((item) => item.correctionUnchecked),
    ).toEqual(["transcript_unreadable"]);
  });
});

describe("lervo knowledge rules violations (ADR-0738)", () => {
  it("counts each rule's results and lists confirmed violations, held and put right", () => {
    const report = ruleViolationsReport({
      entries: [
        entry({
          rules: [
            { ruleId: "rule_c57d", contentHash: "sha256:r", result: "violated" },
            { ruleId: "rule_6342", contentHash: "sha256:p", result: "not_judgeable" },
          ],
          violations: [violation("Now the diffs.")],
          held: true,
          afterHold: { status: "judged", violations: [] },
        }),
        entry({ status: "unchecked", reason: "budget", agentId: "agt_sena" }),
      ],
      unrecorded: 1,
      since: new Date(hoursAgo(24)),
      agentId: null,
      now,
      countedRules: [],
      standing: () => "in_force",
    });
    expect(report.turns).toEqual({
      pending: 0,
      judged: 1,
      unchecked: 1,
      unjudged: 0,
      unrecorded: 1,
    });
    expect(report.rules.rule_6342).toMatchObject({ not_judgeable: 1 });
    expect(report.violations).toEqual([
      expect.objectContaining({
        quote: "Now the diffs.",
        held: true,
        putRight: true,
        found: "first_stop",
      }),
    ]);
    expect(formatRuleViolations(report)).toContain('message 1: "Now the diffs." (held, put right)');
    // `--agent` reads only that agent's turns.
    expect(
      ruleViolationsReport({
        entries: [entry({ violations: [violation("Now the diffs.")] })],
        unrecorded: 0,
        since: new Date(hoursAgo(24)),
        agentId: "agt_sena",
        now,
        countedRules: [],
        standing: () => "in_force",
      }).violations,
    ).toEqual([]);
  });

  it("takes an ISO time or a span back from now", () => {
    expect(violationsSince("6h", now).toISOString()).toBe(hoursAgo(6));
    expect(violationsSince("2026-12-06T00:00:00.000Z", now).toISOString()).toBe(hoursAgo(12));
    expect(() => violationsSince("yesterday", now)).toThrow("--since");
  });
});

describe("a turn another check held, whose later words no judgment read (ADR-1016)", () => {
  const unread = (
    hours: number,
    agentId: string | null,
    reason: "call_failed" | "transcript_unreadable",
    extra: Partial<TurnJudgmentEntry> = {},
  ) =>
    entry({
      at: hoursAgo(hours),
      agentId,
      afterHold: { status: "unchecked", reason, violations: [] },
      ...extra,
    });
  const attention = (entries: TurnJudgmentEntry[]) =>
    ruleComplianceUncheckedItems(entries, [], now, { records: [], unreadable: 0 });
  const failed = unread(3, "agt_noel", "call_failed");

  it("is reported alone, with its reason, and never as sent back", () => {
    const entries = [failed, unread(1, null, "transcript_unreadable")];
    const [item, ...rest] = attention(entries);
    expect(rest).toEqual([]);
    expect(item).toMatchObject({
      unchecked: 0,
      correctionsUnchecked: 0,
      laterWordsUnchecked: 2,
      laterWords: [
        { at: hoursAgo(1), agentId: null, reason: "transcript_unreadable" },
        { at: hoursAgo(3), agentId: "agt_noel", reason: "call_failed" },
      ],
      oldestAt: hoursAgo(3),
    });
    expect(item!.instruction).toContain(
      `2 turns wrote on after another check held them, and no judgment reached those words (no agent at ${hoursAgo(1)}: transcript_unreadable; agt_noel at ${hoursAgo(3)}: call_failed)`,
    );
    expect(item!.instruction).not.toContain("sent back");
    expect(
      formatOperatingAttention({
        status: "attention",
        reportDigest: "sha256:report",
        summary: {},
        coverage: {},
        items: [item],
        limitations: [],
      } as unknown as Parameters<typeof formatOperatingAttention>[0]),
    ).toContain(
      "2 held by another check, later words not judged (no agent transcript_unreadable, agt_noel call_failed)",
    );
  });

  it("is not reported once judged, while its judgment runs, or after a day", () => {
    for (const status of ["judged", "pending"] as const)
      expect(attention([{ ...failed, afterHold: { status, violations: [] } }])).toEqual([]);
    expect(attention([{ ...failed, at: hoursAgo(25) }])).toEqual([]);
  });

  it("is counted once beside a held turn: its correction, or its holder's words, speak for it", () => {
    const sentBack = unread(2, "agt_noel", "call_failed", {
      held: true,
      violations: [violation("Merging.")],
    });
    const named = {
      ...failed,
      afterHold: { ...failed.afterHold!, by: "turn-holder" },
    };
    expect(attention([sentBack, named])[0]).toMatchObject({
      correctionsUnchecked: 1,
      laterWordsUnchecked: 0,
    });
  });

  it("is named in the violations report for its agent and period", () => {
    const report = ruleViolationsReport({
      entries: [
        failed,
        unread(1, "agt_sena", "call_failed"),
        unread(30, "agt_noel", "call_failed"),
      ],
      unrecorded: 0,
      since: new Date(hoursAgo(24)),
      agentId: "agt_noel",
      now,
      countedRules: [],
      standing: () => "in_force",
    });
    expect(report.laterWordsUnchecked).toEqual([
      { at: hoursAgo(3), agentId: "agt_noel", reason: "call_failed" },
    ]);
    expect(formatRuleViolations(report)).toContain(
      `Written after another check held the turn, and not judged:\n  ${hoursAgo(3)} agt_noel: call_failed`,
    );
  });
});
