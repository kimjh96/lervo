import { describe, expect, it } from "vitest";

import {
  knowledgeRuleEndingResponseSchema,
  decideKnowledgeRuleEnding,
  decideStandingRulePair,
  knowledgeRuleEndingRequest,
  knowledgeRuleStatementOrder,
  knowledgeRuleSurveyDigest,
  knowledgeRuleSurveyRequest,
  parseKnowledgeRuleEndingResponse,
  parseKnowledgeRuleSurveyResponse,
  type KnowledgeRuleConflictVerdict,
  type KnowledgeRuleEndingFact,
  type KnowledgeRuleEndingVerdict,
  type KnowledgeRuleStatementTime,
} from "../src/index.js";

const moved = `rule_${"a".repeat(24)}`;
const kept = `rule_${"b".repeat(24)}`;
const absent = `rule_${"c".repeat(24)}`;
const rules = [
  {
    ruleId: moved,
    statedOn: "2026-12-01",
    text: "# Move\n\nMove every project.\nKeep notes.",
    note: "",
  },
  {
    ruleId: kept,
    statedOn: null,
    text: "# Stay\n\nLeave the projects in place.",
    note: "\nEnded: x",
  },
];
const checkRef = `sha256:${"d".repeat(64)}`;

describe("the rule survey's contract", () => {
  const ending = {
    rule: moved,
    quote: "Move every  project.",
    endsWhen: "No project is left.",
    endsOn: null,
    probes: ["~/orca", "~/orca "],
  };
  const answer = (part: Record<string, unknown>) => ({
    schemaVersion: 1,
    overlaps: [],
    endings: [],
    ...part,
  });

  it("gives each rule its date, or says it is unknown, and the note under its text", () => {
    expect(knowledgeRuleSurveyRequest(rules).rules).toEqual([
      { ruleId: moved, statedOn: "2026-12-01", text: rules[0]!.text },
      { ruleId: kept, statedOn: "unknown", text: `${rules[1]!.text}\nEnded: x` },
    ]);
  });

  it("reads the same rule set as the same, and another text or note as another", () => {
    const digest = knowledgeRuleSurveyDigest(rules);
    expect(knowledgeRuleSurveyDigest([...rules].reverse())).toBe(digest);
    expect(knowledgeRuleSurveyDigest([rules[0]!, { ...rules[1]!, statedOn: "2026-12-02" }])).toBe(
      digest,
    );
    expect(knowledgeRuleSurveyDigest([rules[0]!, { ...rules[1]!, note: "" }])).not.toBe(digest);
    expect(knowledgeRuleSurveyDigest([rules[0]!])).not.toBe(digest);
  });

  it("names a pair once whichever way it was told, and never which rule came first", () => {
    const survey = parseKnowledgeRuleSurveyResponse(
      answer({
        overlaps: [
          { first: kept, second: moved, relation: "contradicts" },
          { first: moved, second: kept, relation: "repeats" },
        ],
      }),
      rules,
    );
    expect(survey).toEqual({ overlaps: [[moved, kept]], endings: [], unfounded: 0 });
  });

  it("leaves out and counts what no given rule bears out", () => {
    const survey = parseKnowledgeRuleSurveyResponse(
      answer({
        overlaps: [
          { first: moved, second: moved, relation: "repeats" },
          { first: moved, second: absent, relation: "repeats" },
        ],
        endings: [
          ending,
          { ...ending, quote: "Move them all." },
          { ...ending, rule: absent },
          { ...ending, quote: " " },
        ],
      }),
      rules,
    );
    expect(survey.overlaps).toEqual([]);
    expect(survey.endings).toEqual([
      {
        ruleId: moved,
        quote: "Move every project.",
        endsWhen: "No project is left.",
        endsOn: null,
        probes: ["~/orca"],
      },
    ]);
    expect(survey.unfounded).toBe(5);
  });

  it.each([
    ["no object", null],
    ["another version", answer({ schemaVersion: 2 })],
    ["no overlaps", answer({ overlaps: undefined })],
    ["an unknown relation", answer({ overlaps: [{ first: moved, second: kept, relation: "x" }] })],
    ["an impossible date", answer({ endings: [{ ...ending, endsOn: "2026-13-40" }] })],
    ["a date with a sign", answer({ endings: [{ ...ending, endsOn: "+002026-06-01" }] })],
    ["a date in words", answer({ endings: [{ ...ending, endsOn: "soon" }] })],
    ["a probe of one letter", answer({ endings: [{ ...ending, probes: ["a"] }] })],
    ["a probe too long", answer({ endings: [{ ...ending, probes: ["a".repeat(121)] }] })],
    ["a probe over two lines", answer({ endings: [{ ...ending, probes: ["abc\ndef"] }] })],
    ["too many probes", answer({ endings: [{ ...ending, probes: Array(5).fill("abc") }] })],
    ["a quote too long", answer({ endings: [{ ...ending, quote: "a".repeat(601) }] })],
    ["no end", answer({ endings: [{ ...ending, endsWhen: "" }] })],
    [
      "too many overlaps",
      answer({ overlaps: Array(65).fill({ first: moved, second: kept, relation: "repeats" }) }),
    ],
    ["too many entries", answer({ endings: Array(65).fill(ending) })],
  ])("refuses %s", (_name, value) => {
    expect(() => parseKnowledgeRuleSurveyResponse(value, rules)).toThrow(TypeError);
  });
});

describe("which of two rules was stated first", () => {
  interface Stated {
    ruleId: string;
    statedAt: KnowledgeRuleStatementTime | null;
  }
  const at = (ruleId: string, earliest: string, latest = earliest): Stated => ({
    ruleId,
    statedAt: { earliest: `2026-12-${earliest}`, latest: `2026-12-${latest}` },
  });

  it("orders them only when one was surely stated before the other", () => {
    const [first, second] = [at(kept, "01", "03"), at(moved, "04")];
    expect(knowledgeRuleStatementOrder(first, second)).toEqual({ older: first, newer: second });
    expect(knowledgeRuleStatementOrder(second, first)).toEqual({ older: first, newer: second });
    expect(knowledgeRuleStatementOrder(first, at(moved, "02", "05"))).toBeNull();
    expect(knowledgeRuleStatementOrder(first, at(moved, "03"))).toBeNull();
    expect(knowledgeRuleStatementOrder(first, { ruleId: moved, statedAt: null })).toBeNull();
    expect(knowledgeRuleStatementOrder({ ruleId: moved, statedAt: null }, first)).toBeNull();
  });
});

describe("what a checked overlap of standing rules decides", () => {
  const older = { ruleId: moved, text: rules[0]!.text };
  const newer = { ruleId: kept, text: rules[1]!.text };
  const verdict: KnowledgeRuleConflictVerdict = {
    ruleIds: [moved, kept],
    sharedScope: true,
    relation: "contradict",
    citations: [
      { ruleId: moved, sentence: "Move every project." },
      { ruleId: kept, sentence: "Leave the projects in place." },
    ],
    olderRemains: [],
    checkRef,
  };

  it("ends a contradicted rule, whole or in part, on the check's evidence", () => {
    expect(decideStandingRulePair({ older, newer, verdict })).toMatchObject({
      outcome: "decided",
      decision: { kind: "state", reason: "conflict_check", supersededBy: kept },
    });
    expect(
      decideStandingRulePair({
        older,
        newer,
        verdict: { ...verdict, olderRemains: ["Keep notes."] },
      }),
    ).toMatchObject({
      outcome: "decided",
      decision: { kind: "replaced_part", part: { by: kept, sentences: ["Move every project."] } },
    });
  });

  it("merges a repeat only when nothing of the older rule is left", () => {
    const repeat = { ...verdict, relation: "repeat" as const };
    expect(decideStandingRulePair({ older, newer, verdict: repeat })).toMatchObject({
      outcome: "decided",
      decision: { kind: "state", reason: "merged" },
    });
    expect(
      decideStandingRulePair({
        older,
        newer,
        verdict: { ...repeat, olderRemains: ["Keep notes."] },
      }),
    ).toEqual({ outcome: "kept", reason: "repeats_in_part" });
  });

  it("keeps both when nothing is shown", () => {
    expect(
      decideStandingRulePair({ older, newer, verdict: { ...verdict, relation: "unrelated" } }),
    ).toEqual({ outcome: "kept", reason: "nothing_shown" });
  });
});

describe("what a checked ending decides", () => {
  const text = rules[0]!.text;
  const candidate = { quote: "Move every project.", endsWhen: "No project is left." };
  const facts: KnowledgeRuleEndingFact[] = [
    { id: "date", kind: "date", today: "2026-12-28", statedOn: "2026-12-01" },
    { id: "f1", kind: "commit", on: "2026-12-09", subject: "Moved all", detail: "" },
  ];
  const verdict: KnowledgeRuleEndingVerdict = {
    outcome: "ended",
    facts: ["f1"],
    endedSentences: ["Move every  project."],
    remains: [],
    asksNothing: ["# Move", "Keep notes."],
    checkRef,
  };
  const decide = (part: Partial<KnowledgeRuleEndingVerdict>) =>
    decideKnowledgeRuleEnding({ text, candidate, facts, verdict: { ...verdict, ...part } });

  it("retires a rule with nothing left, on the check and the facts it cites", () => {
    const decided = decide({});
    expect(decided).toMatchObject({
      outcome: "ended",
      decision: { kind: "state", toState: "retired", reason: "ended", by: "lervo" },
    });
    const refs =
      decided.outcome === "ended" && decided.decision.kind === "state"
        ? decided.decision.evidenceRefs
        : [];
    expect(refs).toHaveLength(2);
    expect(refs[0]).toBe(checkRef);
  });

  it("ends only the sentences that are over while others remain", () => {
    expect(decide({ remains: ["Keep notes."] })).toEqual({
      outcome: "ended",
      decision: {
        kind: "ended_part",
        part: { sentences: ["Move every project."], endsWhen: candidate.endsWhen, checkRef },
      },
    });
    expect(
      decide({ endedSentences: ["Move every project.", "Keep notes."], remains: ["Keep notes."] }),
    ).toMatchObject({ decision: { part: { sentences: ["Move every project."] } } });
  });

  it.each([
    ["a sentence", ["# Move"]],
    ["a heading", ["Keep notes."]],
  ])("ends only what the answer named while it says nothing of %s", (_name, asksNothing) => {
    expect(decide({ asksNothing })).toMatchObject({
      outcome: "ended",
      decision: { kind: "ended_part", part: { sentences: ["Move every project."] } },
    });
  });

  it("asks for no word about what is only a mark in the text", () => {
    const marked = "# Move\n\n- Move every project.\n\n---\n";
    expect(
      decideKnowledgeRuleEnding({
        text: marked,
        candidate,
        facts,
        verdict: { ...verdict, asksNothing: ["# Move"] },
      }),
    ).toMatchObject({ decision: { kind: "state", toState: "retired" } });
  });

  it("asks for no second word about a sentence the rule says twice", () => {
    expect(
      decideKnowledgeRuleEnding({
        text: `${text}\nMove every project.\n`,
        candidate,
        facts,
        verdict,
      }),
    ).toMatchObject({ decision: { kind: "state", toState: "retired" } });
  });

  it("ends only a part while a number of the rule stays without a word", () => {
    expect(
      decideKnowledgeRuleEnding({ text: `${text}\n30\n`, candidate, facts, verdict }),
    ).toMatchObject({ decision: { kind: "ended_part" } });
  });

  it("takes an ended sentence that holds more than the quoted words", () => {
    expect(
      decide({ endedSentences: ["# Move Move every project."], asksNothing: ["Keep notes."] }),
    ).toMatchObject({ decision: { kind: "state", toState: "retired" } });
  });

  it("keeps a sentence that the answer names within one that remains", () => {
    expect(
      decide({ endedSentences: ["Move every project.", "notes."], remains: ["Keep notes."] }),
    ).toMatchObject({ decision: { part: { sentences: ["Move every project."] } } });
    expect(
      decide({ endedSentences: ["Move every project. Keep notes."], remains: ["Keep notes."] }),
    ).toEqual({ outcome: "stands", reason: "unverified" });
  });

  it("leaves the rule for an answer that is not an end", () => {
    expect(decide({ outcome: "not_ended" })).toEqual({ outcome: "stands", reason: "not_ended" });
    expect(decide({ outcome: "unknown" })).toEqual({ outcome: "stands", reason: "unknown" });
  });

  it.each([
    ["no fact", { facts: [] }],
    ["a fact it was not given", { facts: ["f1", "f2"] }],
    ["a sentence the rule lacks", { endedSentences: ["Move every project.", "Move all."] }],
    ["a remainder the rule lacks", { remains: ["Keep everything."] }],
    ["words that ask nothing and the rule lacks", { asksNothing: ["# Move", "Why: order."] }],
    ["no ended sentence", { endedSentences: [] }],
    ["a blank among the ended sentences", { endedSentences: ["Move every project.", "  "] }],
    ["a blank among what remains", { remains: ["  "] }],
    ["a sentence that remains as well", { remains: ["Move every project."] }],
    ["another sentence than the one in question", { endedSentences: ["Keep notes."] }],
  ])("leaves the rule for an end shown by %s", (_name, part) => {
    expect(decide(part)).toEqual({ outcome: "stands", reason: "unverified" });
  });

  it("asks the provider for every list the decision reads", () => {
    const { properties, required } = knowledgeRuleEndingResponseSchema as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(required).toContain("asksNothing");
    expect([...required].sort()).toEqual(Object.keys(properties).sort());
  });

  it("reads an answer in contract and refuses any other", () => {
    const answer = {
      schemaVersion: 2,
      outcome: "ended",
      facts: ["f1", "f1"],
      endedSentences: ["Move every project."],
      remains: [],
      asksNothing: ["# Move"],
    };
    expect(parseKnowledgeRuleEndingResponse(answer)).toMatchObject({
      outcome: "ended",
      asksNothing: ["# Move"],
      facts: ["f1"],
      checkRef: expect.stringMatching(/^sha256:/u) as string,
    });
    for (const wrong of [
      null,
      [],
      { ...answer, schemaVersion: 1 },
      { ...answer, outcome: "maybe" },
      { ...answer, facts: Array(9).fill("f1") },
      { ...answer, endedSentences: [""] },
      { ...answer, remains: undefined },
      { ...answer, asksNothing: undefined },
    ])
      expect(() => parseKnowledgeRuleEndingResponse(wrong)).toThrow(TypeError);
    expect(knowledgeRuleEndingRequest({ text, candidate, facts })).toMatchObject({
      rule: { text },
      quote: candidate.quote,
      facts,
    });
  });
});
