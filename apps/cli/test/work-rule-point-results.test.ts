import { sha256 } from "@lervo/repository-knowledge";
import type { OwnerRulePointResult } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { CommandFailure } from "../src/command-error-output.js";
import type { WorkCaller } from "../src/work-caller.js";
import { WorkUsageError } from "../src/work-command-arguments.js";
import type { ReviewRuleValues } from "../src/work-review-rule-values.js";
import {
  addCheckedMove,
  clearRulePoints,
  pendingRulePoints,
  recordRulePoints,
  reviewRuleResults,
  type ReviewRulePorts,
} from "../src/work-rule-point-results.js";
import { GitRunError } from "../src/workspace-base-git.js";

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

const everywhere = { paths: [], roles: [], phases: [], actions: [] };

const reviewed = (ruleId: string, check: string, paths: string[] = []) => ({
  ruleId,
  title: `Title of ${ruleId}`,
  scope: { ...everywhere, paths },
  enforcement: { points: [{ point: "review", check }] },
});

/** KEPT reaches every change, BROKEN only one in `packages/`, and WORDS has no review point. */
const RULES = [
  reviewed(KEPT, "the reviewer reads the diff"),
  reviewed(BROKEN, "the diff names its tests", ["packages/**"]),
  {
    ruleId: WORDS,
    title: null,
    scope: everywhere,
    enforcement: { points: [{ point: "turn_words", check: "" }] },
  },
];

const notRead = async (): Promise<never> => {
  throw new Error("not read");
};

/** A change of `paths`, each ten lines long, under the rules above. */
const ports = (paths: string[], over: Partial<ReviewRulePorts> = {}): ReviewRulePorts => ({
  rules: async () => ({ rules: RULES, unreadable: [] }),
  change: async (_root, commit) => ({ commit, base: "base00", paths: new Set(paths) }),
  lines: async () => 10,
  ...over,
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

const failure = async (promise: Promise<unknown>) => {
  const error = await thrown(promise);
  expect(error).toBeInstanceOf(CommandFailure);
  return error as CommandFailure;
};

describe("the rules a review verdict names (ADR-0743, review)", () => {
  it("gives each named rule's review result on the verdict's work and commit", async () => {
    const results = await reviewRuleResults(
      at,
      { "rule-kept": [KEPT, KEPT], "rule-violated": [`${BROKEN}=packages/a.ts:3`] },
      verdict("problem"),
      ports(["packages/a.ts"]),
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
      {
        ...base,
        ruleId: BROKEN,
        outcome: "violated",
        check: "the diff names its tests",
        evidence: "packages/a.ts:3",
      },
    ]);
  });

  it("reads no rule when there is no verdict, or a verdict off any commit names none", async () => {
    const never = ports([], { rules: notRead, change: notRead });
    expect(await reviewRuleResults(at, {}, verdict(null), never)).toEqual([]);
    expect(await reviewRuleResults(at, {}, verdict("approve", null), never)).toEqual([]);
    expect(await reviewRuleResults(at, {}, verdict("problem"), never)).toEqual([]);
  });

  it("reads no change for an approval on no commit, and records what it names", async () => {
    const [approval] = await reviewRuleResults(
      at,
      { "rule-kept": [KEPT] },
      verdict("approve", null),
      ports([], { change: notRead }),
    );
    expect(approval).toMatchObject({ outcome: "kept", subject: "work:pli_review@none" });
    expect(approval).not.toHaveProperty("evidence");
  });

  it("refuses a line the verdict cannot carry before reading any rule", async () => {
    const at3 = "packages/a.ts:3";
    const cases: [ReviewRuleValues, "approve" | "problem" | null, string | null, string][] = [
      [{ "rule-kept": [KEPT] }, null, "c1", "go with --approve or --problem."],
      [{ "rule-untouched": [KEPT] }, null, "c1", "go with --approve or --problem."],
      [{ "rule-unknown": [`${KEPT}=why`] }, null, "c1", "go with --approve or --problem."],
      [{ "rule-unknown": [KEPT] }, "approve", "c1", "says why you could not tell"],
      [{ "rule-unknown": [`${KEPT}=  `] }, "problem", "c1", "says why you could not tell"],
      [{ "rule-unknown": [`${KEPT}=a\nb`] }, "approve", "c1", "says why you could not tell"],
      [{ "rule-unknown": [`${KEPT}=${"w".repeat(301)}`] }, "approve", "c1", "at most 300"],
      [{ "rule-untouched": [KEPT], "rule-unknown": [`${KEPT}=w`] }, "approve", "c1", "more than"],
      [{ "rule-violated": [BROKEN] }, "approve", "c1", "An approval names no violated rule"],
      [{ "rule-kept": ["rule_55bb"] }, "problem", "c1", "take an owner rule ID such as"],
      [{ "rule-kept": [KEPT], "rule-violated": [KEPT] }, "problem", "c1", "more than once"],
      [{ "rule-kept": [KEPT], "rule-untouched": [KEPT] }, "problem", "c1", "more than once"],
      [{ "rule-kept": [`${KEPT}=a.ts:1`, `${KEPT}=a.ts:2`] }, "problem", "c1", "more than once"],
      [{ "rule-untouched": [`${KEPT}=${at3}`] }, "approve", "c1", "takes a rule ID alone"],
      [{ "rule-kept": [`${KEPT}=packages/a.ts`] }, "approve", "c1", "a changed file and a line"],
      [{ "rule-kept": [`${KEPT}=packages/a.ts:0`] }, "approve", "c1", "a changed file and a line"],
      [{ "rule-kept": [`${KEPT}=${"p".repeat(999)}:1`] }, "approve", "c1", "a changed file and"],
      [{ "rule-kept": [`${KEPT}=${at3}`] }, "approve", null, "name it with --commit."],
      [{ "rule-kept": [KEPT] }, "approve", "c1", "shows where the change keeps a rule"],
    ];
    for (const [values, given, commit, message] of cases) {
      const error = await thrown(
        reviewRuleResults(at, values, verdict(given, commit), ports([], { rules: notRead })),
      );
      expect(error, message).toBeInstanceOf(WorkUsageError);
      expect((error as Error).message).toContain(message);
    }
  });

  it("refuses the verdict when the rules cannot be read or a named rule has no review point", async () => {
    const approve = (named: string[], over: Partial<ReviewRulePorts> = {}) =>
      failure(
        reviewRuleResults(
          at,
          { "rule-untouched": named },
          verdict("approve"),
          ports(["a.ts"], over),
        ),
      );
    const none = await approve([KEPT], { rules: notRead });
    expect(none.code).toBe("work_rule_unreadable");
    expect(none.message).toContain("Lervo could not read the owner rules");
    const one = await approve([KEPT], { rules: async () => ({ rules: [], unreadable: [BROKEN] }) });
    expect(one.code).toBe("work_rule_unreadable");
    expect(one.message).toContain(`owner rules ${BROKEN}`);
    const unknown = await approve([WORDS, `rule_${"d".repeat(24)}`]);
    expect(unknown.code).toBe("work_rule_not_reviewed");
    expect(unknown.message).toContain(`${WORDS}, rule_${"d".repeat(24)} are not owner rules`);
    expect((await approve([WORDS])).message).toContain(`${WORDS} is not an owner rule in force`);
  });
});

describe("an approval judges every rule its change reaches (ADR-0890)", () => {
  const approve = (values: ReviewRuleValues, given: ReviewRulePorts) =>
    reviewRuleResults(at, values, verdict("approve"), given);

  it("refuses an approval that names no rule, with each rule left and its check", async () => {
    const refused = await failure(approve({}, ports(["packages/a.ts", "docs/b.md"])));
    expect(refused.code).toBe("work_rules_unjudged");
    expect(refused.details).toEqual({ ruleIds: [KEPT, BROKEN] });
    expect(refused.message).toContain("The change (2 files since base00) reaches 2 owner rules");
    expect(refused.message).toContain(`- ${BROKEN} "Title of ${BROKEN}": the diff names its tests`);
    expect(refused.message).not.toContain(WORDS);
  });

  it("asks only for the rules left, and never for one whose scope the change does not reach", async () => {
    const kept = { "rule-kept": [`${KEPT}=packages/a.ts:10`] };
    const left = await failure(approve(kept, ports(["packages/a.ts"])));
    expect(left.details).toEqual({ ruleIds: [BROKEN] });
    const outside = await approve({ "rule-kept": [`${KEPT}=docs/b.md:1`] }, ports(["docs/b.md"]));
    expect(outside.map(({ ruleId, outcome }) => [ruleId, outcome])).toEqual([[KEPT, "kept"]]);
    const whole = await approve({ ...kept, "rule-untouched": [BROKEN] }, ports(["packages/a.ts"]));
    expect(whole.map(({ ruleId, outcome }) => [ruleId, outcome])).toEqual([
      [KEPT, "kept"],
      [BROKEN, "untouched"],
    ]);
  });

  it("takes a rule the reviewer could not judge with why, apart from one not touched", async () => {
    const judged = await approve(
      { "rule-untouched": [KEPT], "rule-unknown": [`${BROKEN}= the run needs a=b, not here `] },
      ports(["packages/a.ts"]),
    );
    expect(judged.map(({ ruleId, outcome, reason }) => [ruleId, outcome, reason])).toEqual([
      [KEPT, "untouched", undefined],
      [BROKEN, "unknown", "the run needs a=b, not here"],
    ]);
  });

  it("refuses an approval silent on a rule its scope gives to a commit alone", async () => {
    const scope = { ...everywhere, actions: ["commit" as const] };
    const rules = [{ ...reviewed(KEPT, "the commit is read"), scope }];
    const given = ports(["docs/b.md"], { rules: async () => ({ rules, unreadable: [] }) });
    const refused = await failure(approve({}, given));
    expect(refused.code).toBe("work_rules_unjudged");
    expect(refused.details).toEqual({ ruleIds: [KEPT] });
  });

  it("asks for nothing when no rule has a review point, without reading the change", async () => {
    const none = ports([], {
      rules: async () => ({ rules: [RULES[2]!], unreadable: [] }),
      change: notRead,
    });
    expect(await approve({}, none)).toEqual([]);
  });

  it("refuses evidence outside the change or past the file's end, for a problem too", async () => {
    const problem = (evidence: string) =>
      failure(
        reviewRuleResults(
          at,
          { "rule-violated": [`${BROKEN}=${evidence}`] },
          verdict("problem"),
          ports(["packages/a.ts"]),
        ),
      );
    const outside = await problem("packages/b.ts:1");
    expect(outside.code).toBe("work_rule_evidence_invalid");
    expect(outside.message).toContain("is not in a file the change touches since base00");
    const past = await problem("packages/a.ts:11");
    expect(past.code).toBe("work_rule_evidence_invalid");
    expect(past.message).toContain("is past the file's last line, 10");
  });

  it("refuses the verdict when Git does not say what the commit changes, and hides no other error", async () => {
    const stopped = async (): Promise<never> => {
      throw new GitRunError(null, "git was stopped");
    };
    const unread = await failure(approve({}, ports([], { change: stopped })));
    expect(unread.code).toBe("work_review_change_unreadable");
    expect(unread.message).toContain("git was stopped");
    const kept = { "rule-kept": [`${KEPT}=docs/b.md:1`] };
    const line = await failure(approve(kept, ports(["docs/b.md"], { lines: stopped })));
    expect(line.code).toBe("work_review_change_unreadable");
    const other = await thrown(approve({}, ports([], { change: notRead })));
    expect(other).not.toBeInstanceOf(CommandFailure);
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
