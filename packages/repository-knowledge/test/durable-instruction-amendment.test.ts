import { describe, expect, it } from "vitest";

import {
  keepsRuleTitle,
  ruleAmendment,
  storedRuleText,
} from "../src/durable-instruction-amendment.js";
import { durableInstructionCrossCheckRequest } from "../src/durable-instruction-cross-check.js";
import type { GroundedDurableInstruction } from "../src/durable-instruction.js";
import {
  AMENDED_STATEMENT,
  CRAFT_STANDARD_RULE_FILE,
  CRAFT_STANDARD_STATEMENT,
  CRAFT_STANDARD_TITLE,
  OVERREACHING_STATEMENT,
  OWNER_AMENDMENT_WORDS,
  SHADOW_CLAUSE_AFTER,
  SHADOW_CLAUSE_BEFORE,
} from "./fixtures/craft-standard-amendment.js";

const PATH = "docs/instructions/generated/rule_63422dba20862ac6ceb883ae.md";
const replaced = [{ path: PATH, text: CRAFT_STANDARD_RULE_FILE }];
const proposed = (statement: string) => ({
  title: CRAFT_STANDARD_TITLE,
  statement,
  exceptions: [],
});

describe("an owner's amendment of one clause (ADR-0707)", () => {
  it("reads a stored rule's title, statement, and exceptions", () => {
    expect(storedRuleText(CRAFT_STANDARD_RULE_FILE)).toEqual({
      title: CRAFT_STANDARD_TITLE,
      statement: CRAFT_STANDARD_STATEMENT,
      exceptions: [],
    });
    expect(
      storedRuleText("---\na: 1\n---\n\n# Short\n\nBe short.\n\n## Exceptions\n\n- Errors.\n"),
    ).toEqual({ title: "Short", statement: "Be short.", exceptions: ["Errors."] });
    expect(storedRuleText("no heading")).toBeNull();
    expect(keepsRuleTitle(CRAFT_STANDARD_RULE_FILE, ` ${CRAFT_STANDARD_TITLE} `)).toBe(true);
    expect(keepsRuleTitle(CRAFT_STANDARD_RULE_FILE, "ADE shadows")).toBe(false);
  });

  it("finds only the window-shadow clause changed in the amendment the owner asked for", () => {
    const amendment = ruleAmendment(replaced, proposed(AMENDED_STATEMENT))!;
    expect(amendment.changedClauses).toEqual([
      { part: "statement", before: [SHADOW_CLAUSE_BEFORE], after: [SHADOW_CLAUSE_AFTER] },
    ]);
    expect(amendment.unchangedClauses).toContainEqual({
      part: "title",
      text: CRAFT_STANDARD_TITLE,
    });
    expect(amendment.unchangedClauses).toContainEqual({
      part: "statement",
      text: "windows sit centered",
    });
    // The title, the nine other clauses of the first sentence, and the closing sentence.
    expect(amendment.unchangedClauses).toHaveLength(11);
  });

  it("finds every other clause an amendment also changes", () => {
    const amendment = ruleAmendment(replaced, proposed(OVERREACHING_STATEMENT))!;
    expect(amendment.changedClauses).toEqual([
      { part: "statement", before: [SHADOW_CLAUSE_BEFORE], after: [SHADOW_CLAUSE_AFTER] },
      {
        part: "statement",
        before: ["windows sit centered"],
        after: ["windows open at the top of the screen"],
      },
    ]);
    expect(amendment.unchangedClauses).not.toContainEqual({
      part: "statement",
      text: "windows sit centered",
    });
  });

  it("shows changed titles, added and dropped clauses, and exceptions", () => {
    const amendment = ruleAmendment(
      [
        {
          path: PATH,
          text: "---\n    authority: explicit_user\n---\n\n# Short\n\nBe short; be kind.\n",
        },
      ],
      { title: "Shorter", statement: "Be short.", exceptions: ["Errors stay long."] },
    )!;
    expect(amendment).toEqual({
      path: PATH,
      unchangedClauses: [{ part: "statement", text: "Be short" }],
      changedClauses: [
        { part: "title", before: ["Short"], after: ["Shorter"] },
        { part: "statement", before: ["be kind"], after: [] },
        { part: "exceptions", before: [], after: ["Errors stay long"] },
      ],
    });
  });

  it("is no amendment when the rule keeps no clause, or clauses of two rules", () => {
    expect(
      ruleAmendment(replaced, { title: "Other", statement: "Be short.", exceptions: [] }),
    ).toBeNull();
    expect(ruleAmendment([{ path: PATH, text: null }], proposed(AMENDED_STATEMENT))).toBeNull();
    expect(
      ruleAmendment(
        [
          ...replaced,
          {
            path: "docs/instructions/generated/rule_b.md",
            text: "---\n    authority: explicit_user\n---\n\n# B\n\nwindows sit centered.\n",
          },
        ],
        proposed(AMENDED_STATEMENT),
      ),
    ).toBeNull();
  });

  it("takes no clause of a rule an agent inferred as the owner's earlier words", () => {
    const inferred = CRAFT_STANDARD_RULE_FILE.replace(
      "authority: explicit_user",
      "authority: inferred",
    );
    expect(ruleAmendment([{ path: PATH, text: inferred }], proposed(AMENDED_STATEMENT))).toBeNull();
    expect(
      ruleAmendment(
        [{ path: PATH, text: "# B\n\nNo frontmatter.\n" }],
        proposed("No frontmatter."),
      ),
    ).toBeNull();
  });

  it("shows the check what the earlier rule backs and what the new words must", () => {
    const instruction = {
      disposition: "canonical",
      authority: "explicit_user",
      operation: "replace",
      scope: { kind: "repository", paths: [] },
      title: CRAFT_STANDARD_TITLE,
      statement: AMENDED_STATEMENT,
      exceptions: [],
    } as unknown as GroundedDurableInstruction;
    const request = durableInstructionCrossCheckRequest({
      ownerText: OWNER_AMENDMENT_WORDS,
      precedingAgentTurn: null,
      instruction,
      replaces: replaced,
    });
    expect(request).toMatchObject({
      replaces: replaced,
      amends: {
        path: PATH,
        changedClauses: [{ before: [SHADOW_CLAUSE_BEFORE], after: [SHADOW_CLAUSE_AFTER] }],
      },
    });
    // A rule that replaces without keeping anything is judged against the new words alone.
    const plain = durableInstructionCrossCheckRequest({
      ownerText: OWNER_AMENDMENT_WORDS,
      precedingAgentTurn: null,
      instruction: {
        ...instruction,
        title: "ADE shadows",
        statement: "Menus use the menu shadow.",
      },
      replaces: replaced,
    });
    expect(plain).not.toHaveProperty("amends");
  });

  it("shows the check a corrected rule and its changed clauses, apart from replaced rules (ADR-0938)", () => {
    const request = durableInstructionCrossCheckRequest({
      ownerText: OWNER_AMENDMENT_WORDS,
      precedingAgentTurn: null,
      replaces: [],
      corrects: replaced[0]!,
      instruction: {
        ...proposed(AMENDED_STATEMENT),
        authority: "explicit_user",
        scope: { kind: "repository", paths: [] },
        replaces: [PATH],
      } as unknown as GroundedDurableInstruction,
    });
    expect(request).toMatchObject({
      replaces: [],
      corrects: replaced[0],
      amends: {
        changedClauses: [
          { part: "statement", before: [SHADOW_CLAUSE_BEFORE], after: [SHADOW_CLAUSE_AFTER] },
        ],
      },
    });
  });
});
