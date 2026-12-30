// The owner states a rule again whose sentences a later rule had replaced, or which had ended:
// `lervo knowledge instruction intake` stores it whole again (ADR-1063).
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  changeKnowledgeRule,
  readKnowledgeContent,
  readKnowledgeStore,
  readStoreInstructionPlanning,
  recordOwnerTurn,
  writeKnowledge,
  writeOwnerKnowledgeRule,
  type KnowledgeRuleScopeAsk,
} from "@lervo/repository-knowledge-runtime";
import {
  canonicalJson,
  knowledgeRuleProfileItemId,
  knowledgeStoreRequestId,
  sha256,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { formatIntake } from "../src/durable-instruction-intake-format.js";
import {
  correctionScene,
  DAY_MS,
  instruction,
  intake,
  LONG_AGO,
  messageIdAt,
  OTHER_WORDS,
  pathOf,
  storedRule,
  storeRepository,
} from "./owner-rule-correction-fixture.js";

correctionScene();

const OVER = "Stop a build after ten minutes.";
const LATER_SENTENCE = "Stop a build after twenty minutes.";
const BUILDS = instruction("Builds", `${OVER} Name the build that was stopped.`);
const LATER_RULE = instruction("Build time", LATER_SENTENCE);
const LATER_WORDS = "Twenty minutes for a build.";
const AGAIN = "Ten minutes for a build after all, and name it.";
const YESTERDAY = new Date(Date.now() - DAY_MS);
const TWO_DAYS_AGO = new Date(Date.now() - 2 * DAY_MS);

/** The clock stands still in these tests, so words said after a change need a later time. */
const inAMinute = () => new Date(Date.now() + 60_000);

type Over = "ended" | "replaced" | "replaced by a rule that is over";

const unrelated = {
  schemaVersion: 2,
  sharedScope: true,
  olderRemains: [],
  relation: "unrelated",
  citations: [],
};
const contradicts = {
  ...unrelated,
  relation: "contradict",
  citations: [
    { rule: "older", sentence: LATER_SENTENCE },
    { rule: "newer", sentence: OVER },
  ],
};

async function inStore<T>(
  root: string,
  run: (store: KnowledgeStoreStorage) => Promise<T>,
): Promise<T> {
  const store = await openKnowledgeStoreStorage(root);
  try {
    return await run(store);
  } finally {
    await store.close();
  }
}

/** Stores in the rule's profile that `OVER` has ended, as the rule review does. */
async function endPart(store: KnowledgeStoreStorage, ruleId: string): Promise<void> {
  const ledger = readKnowledgeStore(store);
  const itemId = knowledgeRuleProfileItemId(ruleId);
  const stored = await readKnowledgeContent(store, ledger.items.get(itemId)!.contentHash);
  const endedParts = [
    { sentences: [OVER], endsWhen: "the builds are fast", checkRef: sha256("check") },
  ];
  const bytes = Buffer.from(
    canonicalJson({ ...(JSON.parse(stored.toString()) as object), endedParts }),
  );
  const contentHash = sha256(bytes);
  const written = await writeKnowledge(store, {
    request: {
      requestId: knowledgeStoreRequestId({ endedParts, base: ledger.version }),
      origin: "lervo",
      baseVersion: ledger.version,
      afterRequestIds: [],
      changes: [{ itemId, kind: "rule_profile", contentHash }],
    },
    contents: new Map([[contentHash, bytes]]),
    writer: "local",
  });
  expect(written).toMatchObject({ outcome: "publish" });
}

/** A stored rule, `BUILDS`, that no longer has `OVER`. */
async function scene(over: Over, saidAt = LONG_AGO) {
  const root = await storeRepository();
  const ruleId = await storedRule(root, OTHER_WORDS, BUILDS, saidAt);
  const laterId =
    over === "ended" ? null : await storedRule(root, LATER_WORDS, LATER_RULE, YESTERDAY);
  const planning = async () => (await readStoreInstructionPlanning(root))!;
  const textOf = async (id: string) => (await (await planning()).readRule(pathOf(id)))!;
  const olderContentHash = sha256(await textOf(ruleId));
  const laterText = laterId === null ? null : await textOf(laterId);
  await inStore(root, async (store) => {
    if (laterId === null || laterText === null) {
      await endPart(store, ruleId);
      return;
    }
    await writeOwnerKnowledgeRule(store, {
      statementId: "statement-replaces-a-part",
      ruleId: laterId,
      text: laterText,
      supersedes: [],
      checkedReplacedParts: [
        { ruleId, olderContentHash, sentences: [OVER], checkRef: sha256("check") },
      ],
    });
    if (over === "replaced by a rule that is over")
      await changeKnowledgeRule(store, {
        ruleId: laterId,
        request: {
          kind: "state",
          toState: "retired",
          reason: "ended",
          by: "lervo",
          evidenceRefs: [sha256("evidence")],
        },
      });
  });
  const note = async () => (await planning()).partsNote(pathOf(ruleId));
  expect(await note()).toContain(OVER);
  let judged = 0;
  return {
    root,
    ruleId,
    laterId,
    planning,
    note,
    judged: () => judged,
    async say(words: string, saidAt: Date, body: object = {}, verdict: object = unrelated) {
      const ask: KnowledgeRuleScopeAsk = async ({ request }) => {
        if ((request as { task?: string }).task !== "owner_rule_conflict_check")
          return { status: "failed" };
        judged += 1;
        return { status: "answered", value: verdict };
      };
      await recordOwnerTurn(root, {
        turn: words,
        precedingAgentTurn: null,
        messageId: messageIdAt(saidAt),
        now: saidAt,
      });
      return intake(
        root,
        { request: words, ownerWords: [words], ...body },
        BUILDS,
        async () => ({ verdict: "agree", reasonIds: [] }),
        ask,
      );
    },
  };
}

describe("intake of a rule with sentences that are over, said again", () => {
  it.each(["ended", "replaced", "replaced by a rule that is over"] as const)(
    "brings the %s sentences back",
    async (over) => {
      const f = await scene(over);

      const { result, stderr } = await f.say(AGAIN, inAMinute());

      expect(result, stderr).toMatchObject({ status: "applied", ruleId: f.ruleId });
      expect(await f.note()).toBe("");
      // Only a rule in force that had replaced the sentence is judged with the words.
      expect(f.judged()).toBe(over === "replaced" ? 1 : 0);
      if (over === "replaced")
        expect((await f.planning()).inactiveRuleIds.has(f.laterId!)).toBe(false);
      // Said once more, the whole rule is in force as it is.
      expect((await f.say(AGAIN, inAMinute())).result).toMatchObject({ status: "current" });
    },
  );

  it("ends the later rule the words contradict", async () => {
    const f = await scene("replaced");

    const { result, stderr } = await f.say(AGAIN, inAMinute(), {}, contradicts);

    expect(result, stderr).toMatchObject({
      status: "applied",
      replacedPaths: [pathOf(f.laterId!)],
    });
    expect(await f.note()).toBe("");
    expect((await f.planning()).inactiveRuleIds.has(f.laterId!)).toBe(true);
  });

  it.each(["ended", "replaced"] as const)(
    "brings no %s sentence back for the very words the rule came from",
    async (over) => {
      const f = await scene(over, TWO_DAYS_AGO);

      const { result, stderr } = await f.say(OTHER_WORDS, TWO_DAYS_AGO);

      expect(result, stderr).toMatchObject({ status: "current", ruleId: f.ruleId });
      expect(await f.note()).toContain(OVER);
      expect(f.judged()).toBe(0);
    },
  );

  it.each([unrelated, contradicts])(
    "keeps a rule said later when older words are stored after it, judged $relation",
    async (verdict) => {
      const f = await scene("replaced");

      const { result, stderr } = await f.say(AGAIN, TWO_DAYS_AGO, {}, verdict);

      expect(result, stderr).toMatchObject({
        status: "current",
        ruleId: f.ruleId,
        reasonIds: expect.arrayContaining(["sentences_over_since"]),
      });
      expect(await f.note()).toContain(OVER);
      expect((await f.planning()).inactiveRuleIds.has(f.laterId!)).toBe(false);
      expect(f.judged()).toBe(0);
      expect(formatIntake(result!, null)).toContain("quote what the owner says now");
    },
  );

  it("wakes a dormant rule for older words, without the sentence a later rule took", async () => {
    const f = await scene("replaced");
    await inStore(f.root, (store) =>
      changeKnowledgeRule(store, {
        ruleId: f.ruleId,
        request: {
          kind: "state",
          toState: "dormant",
          reason: "scope_unmatched",
          by: "lervo",
          evidenceRefs: [sha256("evidence")],
        },
      }),
    );
    expect((await f.planning()).inactiveRuleIds.has(f.ruleId)).toBe(true);

    const { result, stderr } = await f.say(AGAIN, TWO_DAYS_AGO, {}, contradicts);

    expect(result, stderr).toMatchObject({
      status: "current",
      ruleId: f.ruleId,
      reasonIds: expect.arrayContaining(["sentences_over_since"]),
    });
    expect((await f.planning()).inactiveRuleIds.has(f.ruleId)).toBe(false);
    expect(await f.note()).toContain(OVER);
    expect((await f.planning()).inactiveRuleIds.has(f.laterId!)).toBe(false);
    expect(f.judged()).toBe(0);
  });

  it("brings no ended sentence back by words said before it ended", async () => {
    const f = await scene("ended");

    const { result, stderr } = await f.say(AGAIN, YESTERDAY);

    expect(result, stderr).toMatchObject({
      status: "current",
      reasonIds: expect.arrayContaining(["sentences_over_since"]),
    });
    expect(await f.note()).toContain(OVER);
  });

  it("brings nothing back when the rule is corrected to what it says already", async () => {
    const f = await scene("ended");

    const { result, stderr } = await f.say("Read the rule again.", new Date(), {
      ownerWords: [OTHER_WORDS],
      corrects: f.ruleId,
    });

    expect(result, stderr).toMatchObject({
      status: "not_stored",
      reasonIds: expect.arrayContaining(["restatement_unchanged"]),
    });
    expect(await f.note()).toContain(OVER);
  });

  it("brings nothing back when the words of another rule are read as this one", async () => {
    const f = await scene("ended");
    const otherId = await storedRule(f.root, LATER_WORDS, LATER_RULE, YESTERDAY);

    const { result, stderr } = await f.say("Read the rule again.", new Date(), {
      ownerWords: [LATER_WORDS],
      corrects: otherId,
    });

    expect(result, stderr).toMatchObject({
      status: "held",
      reasonIds: expect.arrayContaining(["restates_another_rule"]),
    });
    expect(await f.note()).toContain(OVER);
    expect((await f.planning()).inactiveRuleIds.has(otherId)).toBe(false);
  });

  it("answers a correction that repeats this rule's first words as a correction", async () => {
    const f = await scene("ended", TWO_DAYS_AGO);
    const otherId = await storedRule(f.root, LATER_WORDS, LATER_RULE, YESTERDAY);

    const { result, stderr } = await f.say(OTHER_WORDS, TWO_DAYS_AGO, { corrects: otherId });

    expect(result, stderr).toMatchObject({ status: "held" });
    expect(await f.note()).toContain(OVER);
  });

  /** A rule the review ended as a whole now. */
  const wholeRuleEnded = async () => {
    const f = await scene("ended", TWO_DAYS_AGO);
    await inStore(f.root, (store) =>
      changeKnowledgeRule(store, {
        ruleId: f.ruleId,
        request: {
          kind: "state",
          toState: "retired",
          reason: "ended",
          by: "lervo",
          evidenceRefs: [sha256("evidence")],
        },
      }),
    );

    return { ...f, ended: async () => (await f.planning()).inactiveRuleIds.has(f.ruleId) };
  };

  it.each([
    ["the very words it came from", OTHER_WORDS, TWO_DAYS_AGO],
    ["words said before it ended", AGAIN, YESTERDAY],
  ])("leaves a rule ended as a whole for %s, and says what to do", async (_which, words, at) => {
    const f = await wholeRuleEnded();

    const { result, stderr } = await f.say(words, at);

    expect(result, stderr).toMatchObject({
      status: "held",
      reasonIds: expect.arrayContaining(["restates_inactive_rule"]),
    });
    expect(await f.ended()).toBe(true);
    const shown = formatIntake(result!, null);
    expect(shown).toContain("quote what the owner says now");
    expect(shown).not.toContain("corrects");
  });

  it("puts a rule ended as a whole in force again for words said since", async () => {
    const f = await wholeRuleEnded();

    const { result, stderr } = await f.say(AGAIN, inAMinute());

    expect(result, stderr).toMatchObject({ status: "applied", ruleId: f.ruleId });
    expect(await f.ended()).toBe(false);
  });
});
