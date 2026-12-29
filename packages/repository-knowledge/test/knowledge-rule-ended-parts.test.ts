import { describe, expect, it } from "vitest";

import {
  currentEndedParts,
  deliveredTokenContentHash,
  initialKnowledgeRuleProfile,
  knowledgeRuleBlock,
  knowledgeRuleDeliveredToken,
  knowledgeRulePartsNote,
  knowledgeRuleProfile,
  MAXIMUM_ENDS_WHEN_CHARACTERS,
  ownerStatedKnowledgeRuleProfile,
  parseKnowledgeRuleProfile,
  sha256,
  serializeKnowledgeRuleProfile,
  validKnowledgeRuleEndedParts,
  withEndedPart,
  withEndedParts,
  withStoredKnowledgeRuleProfile,
  type KnowledgeRuleEndedPart,
  type KnowledgeRuleProfile,
} from "../src/index.js";

const ruleId = `rule_${"a".repeat(24)}`;
const later = `rule_${"b".repeat(24)}`;
const text = `---\nrule_id: "${ruleId}"\ntitle: "Move the projects"\n---\n\n# Move the projects\n\nMove every  project.\nKeep the history.\n`;
const rule = knowledgeRuleProfile(ruleId, text, sha256(text))!;
const part: KnowledgeRuleEndedPart = {
  sentences: ["Move every project."],
  endsWhen: "Every project was moved.",
  checkRef: `sha256:${"c".repeat(64)}`,
};

function delivered(profile: Partial<KnowledgeRuleProfile>): KnowledgeRuleProfile {
  return { ...rule, ...profile };
}

describe("ended parts", () => {
  it("accepts only distinct parts with sentences, an end, and a check", () => {
    expect(validKnowledgeRuleEndedParts([part])).toBe(true);
    for (const wrong of [
      undefined,
      [],
      [null],
      [{ ...part, more: 1 }],
      [{ ...part, sentences: [] }],
      [{ ...part, endsWhen: " " }],
      [{ ...part, endsWhen: "x".repeat(MAXIMUM_ENDS_WHEN_CHARACTERS + 1) }],
      [{ ...part, checkRef: "seen" }],
      [part, { ...part, sentences: ["Move  every project."] }],
    ])
      expect(validKnowledgeRuleEndedParts(wrong)).toBe(false);
  });

  it("keeps a sentence under the part that named it first", () => {
    const again = { ...part, sentences: ["Move every  project.", "Keep the history."] };
    expect(withEndedPart([part], again)).toEqual([
      part,
      { ...part, sentences: ["Keep the history."] },
    ]);
    expect(withEndedPart([part], part)).toEqual([part]);
    expect(withEndedPart(undefined, part)).toEqual([part]);
  });

  it("holds only for sentences the text still says", () => {
    expect(currentEndedParts([part], text)).toEqual([part]);
    expect(currentEndedParts([part], "Keep the history.")).toEqual([]);
    expect(currentEndedParts(undefined, text)).toEqual([]);
  });

  it("stays in the stored profile, and a malformed one is not read", () => {
    const profile = withEndedParts(initialKnowledgeRuleProfile(rule), [part]);
    expect(parseKnowledgeRuleProfile(serializeKnowledgeRuleProfile(profile))).toEqual(profile);
    expect("endedParts" in withEndedParts(profile, [])).toBe(false);
    expect(
      parseKnowledgeRuleProfile(
        new TextEncoder().encode(JSON.stringify({ ...profile, endedParts: [{ sentences: [] }] })),
      ),
    ).toBeNull();
  });

  it("reaches delivery until the owner states the rule again", () => {
    const profile = withEndedParts(initialKnowledgeRuleProfile(rule), [part]);
    expect(withStoredKnowledgeRuleProfile(rule, profile).endedParts).toEqual([part]);
    const changed = { ...rule, text: "Keep the history.", contentHash: sha256("new") };
    expect("endedParts" in withStoredKnowledgeRuleProfile(changed, profile)).toBe(false);
    expect("endedParts" in ownerStatedKnowledgeRuleProfile(rule, profile).profile).toBe(false);
  });
});

describe("what a session is told of the parts", () => {
  const replaced = { by: later, sentences: ["Keep the history."], checkRef: part.checkRef };

  it("names each ended sentence and what ended it under the rule's text", () => {
    expect(knowledgeRulePartsNote({})).toBe("");
    const note = knowledgeRulePartsNote({ replacedParts: [replaced], endedParts: [part] });
    expect(note).toContain(
      `${later} (\`lervo knowledge rules show ${later}\`), takes the place of these sentences`,
    );
    expect(note).toContain(
      'has ended (Every project was moved.); everything else in this rule still applies:\n- "Move every project."',
    );
    expect(knowledgeRuleBlock(delivered({ endedParts: [part] }))).toContain(
      knowledgeRulePartsNote({ endedParts: [part] }),
    );
  });

  it("gives a session that holds the rule a new token when a part ends, and only then", () => {
    const whole = knowledgeRuleDeliveredToken(rule);
    const partly = knowledgeRuleDeliveredToken(delivered({ replacedParts: [replaced] }));
    const ended = knowledgeRuleDeliveredToken(delivered({ endedParts: [part] }));
    const both = knowledgeRuleDeliveredToken(
      delivered({ replacedParts: [replaced], endedParts: [part] }),
    );
    expect(whole).toBe(rule.contentHash);
    expect(new Set([whole, partly, ended, both]).size).toBe(4);
    expect(deliveredTokenContentHash(both)).toBe(rule.contentHash);
    // The check that judged the part is not told, so another check of the same end tells nobody.
    expect(
      knowledgeRuleDeliveredToken(delivered({ endedParts: [{ ...part, checkRef: "evt_9" }] })),
    ).toBe(ended);
  });
});
