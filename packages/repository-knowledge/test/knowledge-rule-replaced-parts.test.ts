import { describe, expect, it } from "vitest";

import {
  currentReplacedParts,
  decideFromConflictCheck,
  deliveredTokenContentHash,
  knowledgeRuleDeliveredToken,
  initialKnowledgeRuleProfile,
  knowledgeRuleProfile,
  parseKnowledgeRuleProfile,
  knowledgeRulePartsNote,
  sha256,
  validKnowledgeRuleReplacedParts,
  withCurrentReplacedParts,
  replacedSentencesByRule,
  replacingRuleStanding,
  ruleTextWithout,
  returnedReplacedParts,
  validKnowledgeRuleReturnedParts,
  withReplacedPartsBy,
  withStoredKnowledgeRuleProfile,
  type KnowledgeRuleConflictVerdict,
  type KnowledgeRuleState,
} from "../src/index.js";

const rule = (letter: string) => `rule_${letter.repeat(24)}`;
const [older, newer, other] = [rule("a"), rule("b"), rule("c")] as const;
const checkRef = sha256("check");
const part = { by: newer, sentences: ["Never assume silently."], checkRef };
const text = "# Safety\n\nEvery program is verified.\nNever assume\n  silently.\n";

describe("what the conflict check decides when the older rule holds more than was replaced", () => {
  const verdict: KnowledgeRuleConflictVerdict = {
    ruleIds: [older, newer],
    sharedScope: true,
    relation: "contradict",
    citations: [
      { ruleId: older, sentence: "Never assume silently." },
      { ruleId: older, sentence: "Never assume   silently." },
      { ruleId: newer, sentence: "Use the value as an assumption." },
    ],
    olderRemains: ["Every program is verified."],
    checkRef,
  };
  const decide = (change: Partial<KnowledgeRuleConflictVerdict> = {}) =>
    decideFromConflictCheck({
      older: { ruleId: older, text },
      newer: {
        ruleId: newer,
        text: "Use the value as an assumption.",
        kind: "standing_rule_statement",
      },
      verdict: { ...verdict, ...change },
    });

  it("replaces only the cited sentences, for a contradiction and for a repeat", () => {
    const expected = { kind: "replaced_part", part };
    expect(decide()).toEqual(expected);
    expect(decide({ relation: "repeat" })).toEqual(expected);
  });

  it("decides nothing when a remaining sentence is not in the older rule", () => {
    expect(decide({ olderRemains: ["Every program is signed."] })).toBeNull();
    expect(decide({ olderRemains: [" "] })).toBeNull();
  });

  it("supersedes the whole rule only when nothing of it remains", () => {
    expect(decide({ olderRemains: [] })).toMatchObject({ kind: "state", toState: "superseded" });
  });
});

describe("the replaced parts of a rule", () => {
  it("accepts several entries of one later rule, none the rule itself and none twice", () => {
    expect(
      validKnowledgeRuleReplacedParts([part, { ...part, sentences: ["Another."] }], older),
    ).toBe(true);
    expect(validKnowledgeRuleReplacedParts([part, { ...part, by: other }], older)).toBe(true);
    for (const invalid of [
      undefined,
      [],
      [null],
      [part, part],
      [{ ...part, by: older }],
      [{ ...part, by: "rule_x" }],
      [{ ...part, sentences: [] }],
      [{ ...part, sentences: [" "] }],
      [{ ...part, sentences: ["x".repeat(601)] }],
      [{ ...part, sentences: Array.from({ length: 9 }, () => "x") }],
      [{ ...part, checkRef: "a check" }],
      [{ ...part, note: "x" }],
    ])
      expect(validKnowledgeRuleReplacedParts(invalid, older)).toBe(false);
  });

  it("reads a stored profile only when its replaced parts are valid", () => {
    const profile = initialKnowledgeRuleProfile(knowledgeRuleProfile(older, text, sha256(text))!);
    const read = (replacedParts: unknown) =>
      parseKnowledgeRuleProfile(
        new TextEncoder().encode(JSON.stringify({ ...profile, replacedParts })),
      );
    expect(read([part])).toMatchObject({ replacedParts: [part] });
    expect(read([{ ...part, by: older }])).toBeNull();
  });

  it("puts what a later rule replaces now in place of what it replaced before", () => {
    const again = { sentences: ["Every program is verified."], checkRef };
    expect(withReplacedPartsBy([{ ...part, by: other }, part], newer, [again])).toEqual([
      { ...again, by: newer },
      { ...part, by: other },
    ]);
  });

  it("keeps a sentence several marks name once, and no mark left without one", () => {
    const second = sha256("another check");
    const marks = [
      { sentences: ["One.", "Two."], checkRef },
      { sentences: ["  Two.", "Three."], checkRef: second },
      { sentences: ["One."], checkRef: second },
    ];
    expect(withReplacedPartsBy(undefined, newer, marks)).toEqual([
      { by: newer, sentences: ["One.", "Two."], checkRef },
      { by: newer, sentences: ["Three."], checkRef: second },
    ]);
  });

  it("tells the sentences of one later rule together", () => {
    const parts = [part, { ...part, by: other }, { ...part, sentences: ["Two."] }];
    expect(replacedSentencesByRule(parts)).toEqual([
      { by: newer, sentences: ["Never assume silently.", "Two."] },
      { by: other, sentences: ["Never assume silently."] },
    ]);
    expect(
      knowledgeRulePartsNote({ replacedParts: parts }).split(`owner rule, ${newer}`),
    ).toHaveLength(2);
  });

  it("names the sentences of an ended rule that hold again, unless a standing mark holds them", () => {
    const rule = { ruleId: older, text, parts: [part] };
    const ended = (by: string) => by === newer;
    const back = [{ ruleId: older, by: newer, sentences: ["Never assume silently."] }];
    expect(returnedReplacedParts(rule, ended, [])).toEqual(back);
    expect(returnedReplacedParts(rule, () => false, [])).toEqual([]);
    expect(returnedReplacedParts({ ...rule, text: "# Safety\n" }, ended, [])).toEqual([]);
    const wider = { ...part, by: other, sentences: ["verified. Never assume silently."] };
    expect(returnedReplacedParts(rule, ended, [wider])).toEqual([]);
    const elsewhere = { ...part, by: other, sentences: ["Every program is verified."] };
    expect(returnedReplacedParts(rule, ended, [elsewhere])).toEqual(back);
  });

  it("reads returned parts only of other rules, in full, and in a valid profile", () => {
    const entry = { ruleId: older, by: other, sentences: ["Never assume silently."] };
    expect(validKnowledgeRuleReturnedParts([entry], newer)).toBe(true);
    for (const invalid of [
      undefined,
      [],
      [null],
      [{ ...entry, ruleId: newer }],
      [{ ...entry, by: newer }],
      [{ ...entry, ruleId: "rule_x" }],
      [{ ...entry, by: "rule_x" }],
      [{ ...entry, sentences: [] }],
      [{ ...entry, note: "x" }],
    ])
      expect(validKnowledgeRuleReturnedParts(invalid, newer)).toBe(false);
    const profile = initialKnowledgeRuleProfile(knowledgeRuleProfile(newer, text, sha256(text))!);
    const read = (returnedParts: unknown) =>
      parseKnowledgeRuleProfile(
        new TextEncoder().encode(JSON.stringify({ ...profile, returnedParts })),
      );
    expect(read([entry])).toMatchObject({ returnedParts: [entry] });
    expect(read([{ ...entry, by: newer }])).toBeNull();
  });

  it.each([
    ["active", true],
    ["dormant", true],
    ["unknown", true],
    ["superseded", false],
    ["retired", false],
    ["finished", true],
    ["absent", false],
  ] as const)("while the later rule is %s, the part holds: %s", (state, holds) => {
    expect(currentReplacedParts([part], text, () => state)).toEqual(holds ? [part] : []);
  });

  it.each([
    [{ state: "retired", retiredBecause: "ended" }, "finished"],
    [{ state: "retired", retiredBecause: "owner_said" }, "retired"],
    [{ state: "retired", retiredBecause: "scope_gone" }, "retired"],
    [{ state: "retired" }, "retired"],
    [{ state: "active", retiredBecause: "ended" }, "active"],
    [null, "absent"],
  ] as const)("reads a later rule %o as %s", (later, standing) => {
    expect(replacingRuleStanding(later)).toBe(standing);
  });

  it("takes the longest sentence out of a text first", () => {
    expect(ruleTextWithout("Keep notes. Keep notes of it. Go.", ["Keep notes.", "Keep"])).toBe(
      "notes of it. Go.",
    );
    expect(ruleTextWithout("Move all now. Go.", ["Move all", "Move all now."])).toBe("Go.");
  });

  it("does not join the words on both sides of a sentence it takes out", () => {
    expect(ruleTextWithout("Keep(Move all.)notes. Go.", ["(Move all.)", "Keepnotes."])).toBe(
      "Keep notes. Go.",
    );
  });

  it("drops a sentence the rule's text no longer has, and an entry with none left", () => {
    const both = { ...part, sentences: ["Never assume silently.", "Gone."] };
    expect(currentReplacedParts([both], text, () => "active")).toEqual([part]);
    expect(currentReplacedParts([both], "# Safety\n", () => "active")).toEqual([]);
  });

  it("reads the later rule's state from the whole set, an unreadable one as unknown", () => {
    const rules = (state: KnowledgeRuleState) => [
      { ruleId: older, text, state: "active" as const, replacedParts: [part] },
      { ruleId: newer, text: "x", state },
    ];
    expect(withCurrentReplacedParts(rules("active"), [])[0]!.replacedParts).toEqual([part]);
    expect(withCurrentReplacedParts(rules("retired"), [])[0]).not.toHaveProperty("replacedParts");
    const because = (retiredBecause: "ended" | "owner_said") =>
      withCurrentReplacedParts(
        rules("retired").map((each) => ({ ...each, retiredBecause })),
        [],
      )[0]!;
    expect(because("ended").replacedParts).toEqual([part]);
    expect(because("owner_said")).not.toHaveProperty("replacedParts");
    const alone = rules("active").slice(0, 1);
    expect(withCurrentReplacedParts(alone, [])[0]).not.toHaveProperty("replacedParts");
    expect(withCurrentReplacedParts(alone, [newer])[0]!.replacedParts).toEqual([part]);
  });

  it("keeps holding when the later rule is read from the store as finished", () => {
    const read = (id: string, body: string) => {
      const file = `---\nrule_id: "${id}"\ntitle: "A rule"\n---\n\n${body}`;
      return knowledgeRuleProfile(id, file, sha256(file))!;
    };
    const replaced = { ...read(older, text), replacedParts: [part] };
    const later = read(newer, "# Later\n\nUse the value.\n");
    const stored = (retiredBecause: "ended" | "owner_said") =>
      withStoredKnowledgeRuleProfile(later, {
        ...initialKnowledgeRuleProfile(later),
        state: "retired",
        retiredBecause,
      });
    expect(withCurrentReplacedParts([replaced, stored("ended")], [])[0]!.replacedParts).toEqual([
      part,
    ]);
    expect(withCurrentReplacedParts([replaced, stored("owner_said")], [])[0]).not.toHaveProperty(
      "replacedParts",
    );
  });

  it("tells the reader which rule replaced which sentences, and that the rest applies", () => {
    expect(knowledgeRulePartsNote({})).toBe("");
    const note = knowledgeRulePartsNote({ replacedParts: [part] });
    expect(note).toContain(newer);
    expect(note).toContain('- "Never assume silently."');
    expect(note).toContain("everything else in this rule still applies");
  });

  it("is told again when what was replaced changes, and not when only the check does", () => {
    const contentHash = sha256(text);
    const token = (parts?: (typeof part)[]) =>
      knowledgeRuleDeliveredToken({
        contentHash,
        ...(parts === undefined ? {} : { replacedParts: parts }),
      });
    expect(token()).toBe(contentHash);
    expect(token([])).toBe(contentHash);
    const told = token([part]);
    expect(told).not.toBe(contentHash);
    expect(token([{ ...part, sentences: ["Every program is verified."] }])).not.toBe(told);
    expect(token([{ ...part, by: other }])).not.toBe(told);
    expect(token([{ ...part, checkRef: sha256("another check") }])).toBe(told);
    expect(deliveredTokenContentHash(told)).toBe(contentHash);
    expect(deliveredTokenContentHash(contentHash)).toBe(contentHash);
  });
});
