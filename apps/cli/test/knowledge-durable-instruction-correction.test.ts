import {
  readRuleSource,
  readStoreInstructionPlanning,
  recordOwnerTurn,
} from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { formatIntake } from "../src/durable-instruction-intake-format.js";
import { runCli } from "../src/main.js";
import {
  CORRECTED,
  correctionScene,
  DAY_MS,
  fileRepository,
  FIRST_SENTENCE,
  intake,
  LATER,
  LONG_AGO,
  NARROW,
  OTHER,
  OTHER_WORDS,
  pathOf,
  REQUEST,
  storedRule,
  storeRepository,
  WORDS,
} from "./owner-rule-correction-fixture.js";

// ADR-0938: a rule that misstates the owner's words is corrected from the words kept beside it,
// however long ago the owner said them.

correctionScene();

describe("correcting an owner rule from the words kept beside it (ADR-0938)", () => {
  it.each([
    ["the repository", fileRepository],
    ["the knowledge store", storeRepository],
  ])("replaces the rule in %s from month-old words", async (_place, repository) => {
    const root = await repository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const other = await storedRule(root, OTHER_WORDS, OTHER, LATER);
    const before = await readRuleSource(root, narrow);

    const corrected = await intake(
      root,
      { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
      // The classifier also names a rule the words never spoke of; it is not touched.
      { ...CORRECTED, operation: "replace", replaces: [pathOf(other)] },
    );

    expect(corrected.result, corrected.stderr).toMatchObject({
      status: "applied",
      replacedPaths: [pathOf(narrow)],
      heldReplacementPaths: [],
    });
    // Grounding is told of the rule and of what the agent says is wrong, beside the words.
    expect(corrected.notes[0]).toHaveLength(2);
    expect(corrected.notes[0]![0]).toContain("The agent makes product decisions.");
    expect(corrected.notes[0]![1]).toContain(REQUEST);
    // The check gets every kept word, and the rule as the one corrected, not one the words end.
    expect(corrected.checked).toHaveLength(1);
    expect(corrected.checked[0]).toMatchObject({
      ownerText: WORDS,
      ownerTextOmitted: true,
      replaces: [],
      corrects: { path: pathOf(narrow) },
    });
    expect(corrected.checked[0]!.corrects!.text).toContain("The agent makes product decisions.");
    // The new rule rests on the same words, said when they were.
    const after = await readRuleSource(root, corrected.result!.ruleId!);
    expect(after).toMatchObject({
      ownerWords: before!.ownerWords,
      messages: before!.messages,
      sentences: [
        { text: "The agent makes every decision", label: "checked_wording", message: null },
        { text: "Tell me only what you decided", label: "owner_words", message: 0 },
      ],
    });
    expect(after!.messages[0]!.saidAt).toBe(LONG_AGO.toISOString());
    // The old rule is out of force with its source.
    expect(await readRuleSource(root, narrow)).toBeNull();
    expect(await readRuleSource(root, other)).not.toBeNull();
    const store = await readStoreInstructionPlanning(root);
    if (store !== null) {
      expect(await store.readTarget(pathOf(narrow))).toBeNull();
      expect(await store.readTarget(pathOf(other))).not.toBeNull();
    }
    // Its words can correct it no more.
    const again = await intake(
      root,
      { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
      CORRECTED,
    );
    expect(again.result).toMatchObject({
      status: "not_stored",
      reasonIds: ["corrected_rule_not_in_force"],
    });
    expect(again.checked).toEqual([]);
  });

  it.each([
    ["the repository", fileRepository],
    ["the knowledge store", storeRepository],
  ])(
    "corrects a rule in %s stated again only from the newest words",
    async (_place, repository) => {
      const root = await repository();
      const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
      const newest = "You decide what the product does.";
      expect(await storedRule(root, newest, NARROW, LATER, "current")).toBe(narrow);
      const before = await readRuleSource(root, narrow);

      const older = await intake(
        root,
        { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
        CORRECTED,
      );
      expect(older.result, older.stderr).toMatchObject({
        status: "not_stored",
        ruleId: null,
        reasonIds: ["newest_owner_words_not_quoted"],
      });
      expect(older.checked).toEqual([]);
      expect(formatIntake(older.result!, null)).toContain("Quote a sentence of the newest words");
      expect(await readRuleSource(root, narrow)).toEqual(before);
      const shown: string[] = [];
      await runCli(["knowledge", "rules", "show", narrow], {
        cwd: root,
        stdout: (message) => shown.push(message),
        stderr: () => {},
      });
      expect(shown.join("")).toMatch(
        /Stated again \(sent in the app, [^)]+\):\n> You decide what/u,
      );

      // The check still gets every kept word, and the new rule is dated by the newest.
      const corrected = await intake(
        root,
        { request: REQUEST, ownerWords: [newest], corrects: narrow },
        CORRECTED,
      );
      expect(corrected.result, corrected.stderr).toMatchObject({ status: "applied" });
      expect(corrected.checked[0]!.ownerText).toBe(`${WORDS}\n\n${newest}`);
      const after = await readRuleSource(root, corrected.result!.ruleId!);
      expect(after!.messages.map((message) => message.saidAt)).toEqual([
        LONG_AGO.toISOString(),
        LATER.toISOString(),
      ]);
    },
  );

  it("reads what the owner said before the corrected words while it is kept (ADR-0953)", async () => {
    const root = await fileRepository();
    const agent = `agt_${"a".repeat(24)}`;
    const recent = new Date(LONG_AGO.getTime() + 29 * DAY_MS);
    await recordOwnerTurn(root, {
      turn: "Let us talk about the roadmap.",
      precedingAgentTurn: null,
      messageId: "message-before",
      addressedAgentId: agent,
      now: new Date(recent.getTime() - DAY_MS),
    });
    const narrow = await storedRule(root, WORDS, NARROW, recent, "applied", agent);
    const corrected = await intake(
      root,
      { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
      CORRECTED,
    );
    expect(corrected.notes[0]).toHaveLength(3);
    expect(corrected.notes[0]![0]).toBe("Let us talk about the roadmap.");
    expect(corrected.checked[0]!.earlierTurns).toEqual([
      { ownerTurn: "Let us talk about the roadmap.", precedingAgentTurn: null },
    ]);
  });

  it("takes the words kept beside a rule for that rule only", async () => {
    const root = await fileRepository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const other = await storedRule(root, OTHER_WORDS, OTHER, LATER);
    for (const [body, reasonId] of [
      [{ ownerWords: [FIRST_SENTENCE] }, "owner_words_not_found"],
      [{ ownerWords: [FIRST_SENTENCE], corrects: other }, "owner_words_not_found"],
      [{ ownerWords: ["You make no decision."], corrects: narrow }, "owner_words_not_found"],
      [{ ownerWords: ["You make every"], corrects: narrow }, "owner_words_partial"],
      [{ corrects: narrow }, "owner_words_missing"],
    ] as const) {
      const refused = await intake(root, { request: REQUEST, ...body }, CORRECTED);
      expect(refused.exitCode).toBe(1);
      expect(refused.result, refused.stderr).toMatchObject({ ruleId: null, reasonIds: [reasonId] });
      expect(refused.checked).toEqual([]);
    }
    expect(await readRuleSource(root, narrow)).not.toBeNull();
    const malformed = await intake(
      root,
      { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: "rule_x" },
      CORRECTED,
    );
    expect(malformed.result).toBeNull();
    expect(malformed.exitCode).not.toBe(0);
  });

  it("holds a correction that contradicts what the owner said since", async () => {
    const root = await fileRepository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const later = await storedRule(root, OTHER_WORDS, OTHER, LATER);
    const refused = await intake(
      root,
      { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
      CORRECTED,
      async () => ({
        verdict: "disagree",
        reasonIds: ["later_owner_words_conflict"],
        laterConflicts: [{ path: pathOf(later), laterText: null, ruleText: null }],
      }),
    );
    expect(refused.result).toMatchObject({
      status: "held",
      reasonIds: expect.arrayContaining(["later_owner_words_kept"]),
      laterRules: [{ ruleId: later, saidAt: LATER.toISOString(), reason: "contradicts" }],
    });
    expect(refused.checked[0]!.laterRules!.map((rule) => rule.path)).toEqual([pathOf(later)]);
    expect(await readRuleSource(root, narrow)).not.toBeNull();
  });

  it("stops a correction that would not replace the rule, with its reason", async () => {
    const root = await fileRepository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    await storedRule(root, OTHER_WORDS, OTHER, LATER);
    const scoped = { ...CORRECTED, scope: { kind: "paths" as const, paths: ["apps/cli"] } };
    for (const [rule, status, reasonId] of [
      [NARROW, "not_stored", "restatement_unchanged"],
      [OTHER, "held", "restates_another_rule"],
      [scoped, "held", "restated_rule_not_replaced"],
    ] as const) {
      const stopped = await intake(
        root,
        { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
        rule,
      );
      expect(stopped.result, stopped.stderr).toMatchObject({
        status,
        ruleId: null,
        reasonIds: expect.arrayContaining([reasonId]),
      });
      expect(stopped.checked).toEqual([]);
      expect(await readRuleSource(root, narrow)).not.toBeNull();
    }
  });

  it("never leaves a correction to the background queue, which cannot keep the rule it names", async () => {
    const root = await fileRepository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const unfinished = await intake(
      root,
      { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
      CORRECTED,
      async () => {
        throw new Error("unavailable");
      },
    );
    expect(unfinished.result).toMatchObject({
      status: "not_stored",
      captureId: null,
      reasonIds: expect.arrayContaining(["correction_not_queued", "cross_check_unavailable"]),
    });
    expect(formatIntake(unfinished.result!, null)).toContain("submit the correction again");
  });
});
