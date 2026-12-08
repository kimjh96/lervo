import { sha256 } from "@lervo/repository-knowledge";
import type { OwnerRulePointResult } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { CommandFailure } from "../src/command-error-output.js";
import type { WorkCaller } from "../src/work-caller.js";
import { WorkUsageError, type WorkValues } from "../src/work-command-arguments.js";
import {
  addCheckedMove,
  clearRulePoints,
  pendingRulePoints,
  recordRulePoints,
  reviewRuleResults,
} from "../src/work-rule-point-results.js";
import type { WorkMoveRefusalPorts } from "../src/work-rule-move-refusal.js";

const KEPT = `rule_${"a".repeat(24)}`;
const BROKEN = `rule_${"b".repeat(24)}`;
const WORDS = `rule_${"c".repeat(24)}`;

const at = {
  repositoryRoot: "/repo",
  caller: {
    agent: { kind: "agent", agentId: "agt_orin", workspaceId: "wsp_room" },
    session: { provider: "codex", providerSessionId: "session-2" },
  } as unknown as Pick<WorkCaller, "agent" | "session">,
  now: new Date("2026-12-08T02:00:00.000Z"),
};

const reviewed = (ruleId: string, check = "the reviewer reads the diff") => ({
  ruleId,
  title: null,
  enforcement: { points: [{ point: "review" as const, check }] },
});

const rules: WorkMoveRefusalPorts["rules"] = async () => ({
  rules: [
    reviewed(KEPT),
    reviewed(BROKEN, "the diff names its tests"),
    { ruleId: WORDS, title: null, enforcement: { points: [{ point: "turn_words", check: "" }] } },
  ],
  unreadable: [],
});

const verdict = (value: "approve" | "problem" | null, commit: string | null = "abc123") => ({
  verdict: value,
  itemId: "pli_review",
  commit,
});

async function thrown(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

describe("the rules a review verdict names (ADR-0743, review)", () => {
  it("gives each named rule's review result on the verdict's work and commit", async () => {
    const results = await reviewRuleResults(
      at,
      { "rule-kept": [KEPT, KEPT], "rule-violated": [BROKEN] },
      verdict("problem"),
      rules,
    );
    const base = {
      at: "2026-12-08T02:00:00.000Z",
      point: "review",
      provider: "codex",
      sessionDigest: sha256("session-2"),
      agentId: "agt_orin",
      subject: "work:pli_review@abc123",
    };
    expect(results).toEqual([
      { ...base, ruleId: KEPT, outcome: "kept", check: "the reviewer reads the diff" },
      { ...base, ruleId: BROKEN, outcome: "violated", check: "the diff names its tests" },
    ]);
    const [approval] = await reviewRuleResults(
      at,
      { "rule-kept": [KEPT] },
      verdict("approve", null),
      rules,
    );
    expect(approval?.subject).toBe("work:pli_review@none");
  });

  it("reads no rule when the verdict names none", async () => {
    const never: WorkMoveRefusalPorts["rules"] = async () => {
      throw new Error("not read");
    };
    expect(await reviewRuleResults(at, {}, verdict(null), never)).toEqual([]);
    expect(await reviewRuleResults(at, { "rule-kept": [] }, verdict("approve"), never)).toEqual([]);
  });

  it("refuses a line the verdict cannot carry before reading any rule", async () => {
    const cases: [
      Pick<WorkValues, "rule-kept" | "rule-violated">,
      "approve" | "problem" | null,
      string,
    ][] = [
      [
        { "rule-kept": [KEPT] },
        null,
        "--rule-kept and --rule-violated go with --approve or --problem.",
      ],
      [
        { "rule-violated": [BROKEN] },
        "approve",
        "An approval names no violated rule; send --problem with --rule-violated.",
      ],
      [
        { "rule-kept": ["rule_55bb"] },
        "problem",
        "--rule-kept and --rule-violated take an owner rule ID such as rule_0123456789abcdef01234567.",
      ],
      [
        { "rule-kept": [KEPT], "rule-violated": [KEPT] },
        "problem",
        `${KEPT} is named both kept and violated.`,
      ],
    ];
    for (const [values, given, message] of cases) {
      const error = await thrown(reviewRuleResults(at, values, verdict(given), rules));
      expect(error).toBeInstanceOf(WorkUsageError);
      expect((error as Error).message).toBe(message);
    }
  });

  it("refuses the verdict when the rules cannot be read or a named rule has no review point", async () => {
    const failure = async (read: WorkMoveRefusalPorts["rules"], named: string[]) => {
      const error = await thrown(
        reviewRuleResults(at, { "rule-kept": named }, verdict("approve"), read),
      );
      expect(error).toBeInstanceOf(CommandFailure);
      return error as CommandFailure;
    };
    const none = await failure(async () => {
      throw new Error("store unreadable");
    }, [KEPT]);
    expect(none.code).toBe("work_rule_unreadable");
    expect(none.message).toContain("Lervo could not read the owner rules");
    const one = await failure(async () => ({ rules: [], unreadable: [BROKEN] }), [KEPT]);
    expect(one.code).toBe("work_rule_unreadable");
    expect(one.message).toContain(`owner rules ${BROKEN}`);
    const unknown = await failure(rules, [WORDS, `rule_${"d".repeat(24)}`]);
    expect(unknown.code).toBe("work_rule_not_reviewed");
    expect(unknown.message).toContain(`${WORDS}, rule_${"d".repeat(24)} are not owner rules`);
    const single = await failure(rules, [WORDS]);
    expect(single.message).toContain(`${WORDS} is not an owner rule in force`);
  });
});

describe("recording what a written move gathered", () => {
  const entry = (ruleId: string): OwnerRulePointResult => ({
    at: "2026-12-08T02:00:00.000Z",
    ruleId,
    point: "work_record",
    outcome: "kept",
    check: "deny codex_implementation",
    provider: "claude",
    sessionDigest: "sha256:s",
    agentId: "agt_noel",
  });

  it("records each result, and says how many it could not, while the move stands", async () => {
    const pending = pendingRulePoints();
    addCheckedMove(pending, { results: [entry(KEPT), entry(BROKEN)], note: null });
    addCheckedMove(pending, { results: [entry(WORDS)], note: "Lervo could not read the rules." });
    const recorded: string[] = [];
    const note = await recordRulePoints("/repo", pending, async (_root, value) => {
      if (value.ruleId !== KEPT) throw new Error("disk full");
      recorded.push(value.ruleId);
    });
    expect(recorded).toEqual([KEPT]);
    expect(note).toBe(
      [
        "Lervo could not read the rules.",
        "Lervo could not record 2 owner rule results of this move; the move stands, and the day's rule report does not count them.",
      ].join("\n"),
    );
    expect(
      await recordRulePoints("/repo", { results: [entry(KEPT)], notes: [] }, async () => {
        throw new Error("disk full");
      }),
    ).toBe(
      "Lervo could not record 1 owner rule result of this move; the move stands, and the day's rule report does not count it.",
    );
    expect(await recordRulePoints("/repo", pendingRulePoints(), async () => {})).toBe("");
  });

  it("forgets what an attempt gathered when the move starts over", () => {
    const pending = pendingRulePoints();
    addCheckedMove(pending, { results: [entry(KEPT)], note: "a note" });
    clearRulePoints(pending);
    expect(pending).toEqual({ results: [], notes: [] });
  });
});
