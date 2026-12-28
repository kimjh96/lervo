import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  changeKnowledgeRule,
  checkHeldReplacements,
  readKnowledgeRule,
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  readStoreInstructionPlanning,
  restoreKnowledgeRule,
  writeOwnerKnowledgeRule,
  type KnowledgeRuleScopeAsk,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { heldAfterApply } from "../src/durable-instruction-held-check.js";
import { EMPTY_INTAKE_RESULT } from "../src/durable-instruction-intake-outcomes.js";
import { formatIntake } from "../src/durable-instruction-intake-format.js";
import { formatKnowledgeRule } from "../src/knowledge-store-format.js";
import { migrateRulesToStore, storeCommandRepository } from "./knowledge-store-command-fixture.js";

// pli_0db9a6e1: on 2026-12-08 the owner's rule_105c withdrew rule_7f11, but owner words name no
// rule ID, so planning held rule_7f11 and both stayed in force until it was retired by hand.
const OLDER = "rule_7f11dd72b08f5960b6cf9233";
const NEWER = "rule_105c911d61d7484d65817b09";
const olderText =
  "---\nlervo:\n  durableInstruction:\n    ruleId: x\n---\n\n# Move all projects from ~/orca to the Lervo projects location when the Lervo ADE replaces Orca\n\nWhen the Lervo ADE replaces Orca, the owner stops using the folders under ~/orca. Every project there moves to the Lervo projects location (~/Lervo by default) with its registry entry, worktrees, and Lervo state following it, and nothing new may depend on a path under ~/orca.\n";
const newerText =
  "---\nlervo:\n  durableInstruction:\n    ruleId: y\n---\n\n# Leave existing projects under ~/orca in place and start fresh in Lervo\n\nDo not move or migrate the projects under ~/orca. Leave what is there untouched; the owner will start fresh in the Lervo projects location instead. This replaces the earlier rule that required moving all ~/orca projects to the Lervo projects location.\n";
const heldPath = `docs/instructions/generated/${OLDER}.md`;

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let home = "";
beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-rule-conflict-state-"));
  roots.push(home);
  process.env.LERVO_USER_STATE_DIRECTORY = home;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function storeWithOlderRule(): Promise<string> {
  const root = await storeCommandRepository(roots, olderText);
  await migrateRulesToStore(root, new Map([[OLDER, olderText]]), home);
  return root;
}

async function withStore<T>(root: string, run: (storage: KnowledgeStoreStorage) => Promise<T>) {
  const storage = await openKnowledgeStoreStorage(root, { home });
  try {
    return await run(storage);
  } finally {
    await storage.close();
  }
}

/** A provider that answers each call with `answer`, recording what it was sent. */
function answering(answer: unknown, sent: string[] = []): KnowledgeRuleScopeAsk {
  return async ({ stage, request }) => {
    expect(stage).toBe("check");
    sent.push(JSON.stringify(request));
    return { status: "answered", value: answer };
  };
}

const contradiction = {
  schemaVersion: 2,
  olderRemains: [],
  sharedScope: true,
  relation: "contradict",
  citations: [
    {
      rule: "older",
      sentence:
        "Every project there moves to the Lervo projects location (~/Lervo by default) with its registry entry, worktrees, and Lervo state following it, and nothing new may depend on a path under ~/orca.",
    },
    { rule: "newer", sentence: "Do not move or migrate the projects under ~/orca." },
  ],
};

async function check(root: string, ask: KnowledgeRuleScopeAsk) {
  const store = await readStoreInstructionPlanning(root);
  expect(store).not.toBeNull();
  return checkHeldReplacements({
    newer: { ruleId: NEWER, text: newerText },
    subjects: { heldPaths: [heldPath], endingPaths: [], store: store! },
    ask,
  });
}

const stateChanges = (storage: KnowledgeStoreStorage) =>
  storage.events
    .list({ afterSeq: 0, limit: 500, types: ["knowledge.rule.state_changed"] })
    .map((event) => event.payload as Record<string, unknown>);

describe("a newer owner rule supersedes the held rule the conflict check finds it reverses (ADR-0782)", () => {
  it("replays rule_105c over rule_7f11: rule_7f11 is superseded by Lervo in rule_105c's own version", async () => {
    const root = await storeWithOlderRule();
    const sent: string[] = [];
    const checked = await check(root, answering(contradiction, sent));
    expect(checked.status).toBe("checked");
    if (checked.status !== "checked") return;
    expect(checked.kept).toEqual([]);
    expect(checked.supersedes).toEqual([
      expect.objectContaining({ ruleId: OLDER, reason: "newer_statement" }),
    ]);
    // The model sees the two texts as older and newer, never an ID it could copy back.
    expect(sent.join("")).not.toContain(OLDER);
    expect(sent.join("")).not.toContain(NEWER);
    const evidence = checked.supersedes[0]!.evidenceRefs;
    expect(evidence.length).toBe(3);

    await withStore(root, async (storage) => {
      const written = await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_kept",
        ruleId: NEWER,
        text: newerText,
        supersedes: [],
        checkedSupersedes: checked.supersedes,
      });
      if (written.outcome !== "publish") throw new Error(written.outcome);
      expect(written.checkedSupersededRuleIds).toEqual([OLDER]);
      const ledger = readKnowledgeStore(storage);
      expect(await readKnowledgeRuleProfile(storage, ledger, OLDER)).toMatchObject({
        state: "superseded",
        supersededBy: NEWER,
      });
      const newer = await readKnowledgeRuleProfile(storage, ledger, NEWER);
      expect(newer).toMatchObject({ state: "active" });
      // A reversed rule is replaced, not merged: it is no source of the newer rule.
      expect(newer).not.toHaveProperty("mergedFrom");
      expect(stateChanges(storage)).toContainEqual(
        expect.objectContaining({
          ruleId: OLDER,
          version: written.version,
          fromState: "active",
          toState: "superseded",
          by: "lervo",
          reason: "newer_statement",
          supersededBy: NEWER,
          evidenceRefs: evidence,
        }),
      );
    });
  });

  it("leaves the older rule in force when its text changed after the check", async () => {
    const root = await storeWithOlderRule();
    const checked = await check(root, answering(contradiction));
    if (checked.status !== "checked") throw new Error("checked");
    await withStore(root, async (storage) => {
      await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_rewritten",
        ruleId: OLDER,
        text: olderText.replace("by default", "unless the owner names another"),
        supersedes: [],
      });
      const written = await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_kept",
        ruleId: NEWER,
        text: newerText,
        supersedes: [],
        checkedSupersedes: checked.supersedes,
      });
      expect(written.outcome).toBe("publish");
      expect(written.checkedSupersededRuleIds).toEqual([]);
      const ledger = readKnowledgeStore(storage);
      expect(await readKnowledgeRuleProfile(storage, ledger, OLDER)).toMatchObject({
        state: "active",
      });
    });
  });

  it("never lets Lervo supersede a rule without the check's evidence, even past the candidate's validation", async () => {
    const root = await storeWithOlderRule();
    const checked = await check(root, answering(contradiction));
    if (checked.status !== "checked") throw new Error("checked");
    await withStore(root, async (storage) => {
      const written = await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_kept",
        ruleId: NEWER,
        text: newerText,
        supersedes: [],
        checkedSupersedes: checked.supersedes.map((entry) => ({ ...entry, evidenceRefs: [] })),
      });
      expect(written.outcome).toBe("publish");
      expect(written.checkedSupersededRuleIds).toEqual([]);
      expect(
        await readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), OLDER),
      ).toMatchObject({ state: "active" });
    });
  });

  it("keeps a held rule and says why when the check cannot decide", async () => {
    const root = await storeWithOlderRule();
    const kept = async (ask: KnowledgeRuleScopeAsk) => {
      const checked = await check(root, ask);
      if (checked.status !== "checked") return checked.status;
      expect(checked.supersedes).toEqual([]);
      return checked.kept.map((entry) => `${entry.ruleId} ${entry.reason}`).join();
    };
    expect(await kept(answering({ ...contradiction, relation: "unrelated", citations: [] }))).toBe(
      `${OLDER} unrelated`,
    );
    expect(await kept(answering({ ...contradiction, sharedScope: false }))).toBe(
      `${OLDER} scope_not_shared`,
    );
    // A sentence neither rule holds is not evidence.
    const invented = {
      ...contradiction,
      citations: [contradiction.citations[0], { rule: "newer", sentence: "Never touch ~/orca." }],
    };
    expect(await kept(answering(invented))).toBe(`${OLDER} citation_unverified`);
    // One rule cited alone is not evidence of how the two relate.
    const oneSided = { ...contradiction, citations: [contradiction.citations[0]] };
    expect(await kept(answering(oneSided))).toBe(`${OLDER} citation_unverified`);
    expect(await kept(answering({ ...contradiction, relation: "replaces" }))).toBe(
      `${OLDER} check_failed`,
    );
    expect(await kept(async () => ({ status: "failed" }))).toBe(`${OLDER} check_failed`);
    expect(await kept(async () => ({ status: "deferred" }))).toBe("deferred");
  });

  it("supersedes a repeated rule as merged", async () => {
    const root = await storeWithOlderRule();
    const checked = await check(root, answering({ ...contradiction, relation: "repeat" }));
    if (checked.status !== "checked") throw new Error("checked");
    expect(checked.supersedes).toEqual([
      expect.objectContaining({ ruleId: OLDER, reason: "merged" }),
    ]);
  });

  it("reads a held rule the store no longer has as absent, and asks nothing", async () => {
    const root = await storeWithOlderRule();
    const store = await readStoreInstructionPlanning(root);
    let asked = 0;
    const checked = await checkHeldReplacements({
      newer: { ruleId: NEWER, text: newerText },
      subjects: {
        heldPaths: [`docs/instructions/generated/rule_${"b".repeat(24)}.md`],
        endingPaths: [],
        store: store!,
      },
      ask: async () => {
        asked += 1;
        return { status: "failed" };
      },
    });
    expect(asked).toBe(0);
    expect(checked).toEqual({
      status: "checked",
      supersedes: [],
      replacedParts: [],
      kept: [{ ruleId: `rule_${"b".repeat(24)}`, reason: "rule_absent" }],
    });
  });
});

describe("the statement's version records the held rules it kept and the ones it merged (ADR-0782)", () => {
  const profileOf = (storage: KnowledgeStoreStorage, ruleId: string) =>
    readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), ruleId);

  it("records each kept rule with the check's reason in the statement's profile", async () => {
    const root = await storeWithOlderRule();
    const checked = await check(root, answering({ ...contradiction, sharedScope: false }));
    if (checked.status !== "checked") throw new Error("checked");
    await withStore(root, async (storage) => {
      const written = await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_kept",
        ruleId: NEWER,
        text: newerText,
        supersedes: [],
        held: { ruleIds: [OLDER], checkedKept: checked.kept },
      });
      expect(written.outcome).toBe("publish");
      expect(written.heldKept).toEqual([{ ruleId: OLDER, reason: "scope_not_shared" }]);
      expect(await profileOf(storage, NEWER)).toMatchObject({
        heldKept: [{ ruleId: OLDER, reason: "scope_not_shared" }],
      });
      expect(await profileOf(storage, OLDER)).toMatchObject({ state: "active" });
      // A later statement that holds nothing records nothing kept.
      await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_again",
        ruleId: NEWER,
        text: newerText.replace("instead", "from now on"),
        supersedes: [],
      });
      expect(await profileOf(storage, NEWER)).not.toHaveProperty("heldKept");
    });
  });

  it("records a superseded rule whose text changed as rule_changed, and an unchecked one as check_not_run", async () => {
    const root = await storeWithOlderRule();
    const checked = await check(root, answering(contradiction));
    if (checked.status !== "checked") throw new Error("checked");
    const unchecked = `rule_${"c".repeat(24)}`;
    await withStore(root, async (storage) => {
      await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_rewritten",
        ruleId: OLDER,
        text: olderText.replace("by default", "unless the owner names another"),
        supersedes: [],
      });
      const written = await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_kept",
        ruleId: NEWER,
        text: newerText,
        supersedes: [],
        checkedSupersedes: checked.supersedes,
        held: { ruleIds: [unchecked, OLDER], checkedKept: [] },
      });
      const expected = [
        { ruleId: OLDER, reason: "rule_changed" },
        { ruleId: unchecked, reason: "check_not_run" },
      ];
      expect(written.heldKept).toEqual(expected);
      expect(await profileOf(storage, NEWER)).toMatchObject({ heldKept: expected });
    });
  });

  it("lists a held rule merged as a repeat among the newer rule's sources, through a later restatement", async () => {
    const root = await storeWithOlderRule();
    const checked = await check(root, answering({ ...contradiction, relation: "repeat" }));
    if (checked.status !== "checked") throw new Error("checked");
    await withStore(root, async (storage) => {
      const written = await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_merged",
        ruleId: NEWER,
        text: newerText,
        supersedes: [],
        checkedSupersedes: checked.supersedes,
        held: { ruleIds: [OLDER], checkedKept: checked.kept },
      });
      expect(written.heldKept).toEqual([]);
      expect(await profileOf(storage, OLDER)).toMatchObject({
        state: "superseded",
        supersededBy: NEWER,
      });
      const merged = await profileOf(storage, NEWER);
      expect(merged).toMatchObject({ mergedFrom: [OLDER] });
      expect(merged).not.toHaveProperty("heldKept");
      const shown = async () =>
        formatKnowledgeRule((await readKnowledgeRule(storage, root, NEWER))!, null);
      expect(await shown()).toContain(`--- Related rules ---\nMerged from: ${OLDER}\n`);
      await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_restated",
        ruleId: NEWER,
        text: newerText.replace("instead", "from now on"),
        supersedes: [],
      });
      expect(await profileOf(storage, NEWER)).toMatchObject({ mergedFrom: [OLDER] });
      expect(await shown()).toContain(`Merged from: ${OLDER}\n`);
      // Restoring the source undoes the merge: the profile keeps the history, `rules show` drops it.
      await restoreKnowledgeRule(storage, { ruleId: OLDER, restorer: { by: "owner" } });
      expect(await profileOf(storage, OLDER)).toMatchObject({ state: "active" });
      expect(await profileOf(storage, NEWER)).toMatchObject({ mergedFrom: [OLDER] });
      expect(await shown()).not.toContain("Merged from");
      // Superseded again, by another rule, it is that rule's to name, not this one's.
      const other = `rule_${"d".repeat(24)}`;
      await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_replaced_again",
        ruleId: other,
        text: "# Keep the projects under ~/orca where they are\n\nNothing under ~/orca moves.\n",
        supersedes: [OLDER],
      });
      expect(await profileOf(storage, OLDER)).toMatchObject({
        state: "superseded",
        supersededBy: other,
      });
      expect(await shown()).not.toContain("Merged from");
    });
  });

  it("does not record as kept a held rule another statement superseded before this one is written", async () => {
    const root = await storeWithOlderRule();
    const checked = await check(root, answering(contradiction));
    if (checked.status !== "checked") throw new Error("checked");
    const other = `rule_${"c".repeat(24)}`;
    await withStore(root, async (storage) => {
      await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_other",
        ruleId: other,
        text: "# Keep the projects under ~/orca where they are\n\nNothing under ~/orca moves.\n",
        supersedes: [OLDER],
      });
      const written = await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_late",
        ruleId: NEWER,
        text: newerText,
        supersedes: [],
        checkedSupersedes: checked.supersedes,
        held: { ruleIds: [OLDER], checkedKept: [] },
      });
      expect(written.heldKept).toEqual([]);
      expect(await profileOf(storage, NEWER)).not.toHaveProperty("heldKept");
      expect(await profileOf(storage, OLDER)).toMatchObject({ supersededBy: other });
    });
  });

  it("does not record as kept a held rule the owner retired before this one is written", async () => {
    const root = await storeWithOlderRule();
    await withStore(root, async (storage) => {
      await changeKnowledgeRule(storage, {
        ruleId: OLDER,
        request: {
          kind: "state",
          toState: "retired",
          reason: "owner_said",
          by: "owner",
          evidenceRefs: [],
        },
      });
      const written = await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_after_retire",
        ruleId: NEWER,
        text: newerText,
        supersedes: [],
        held: { ruleIds: [OLDER], checkedKept: [] },
      });
      expect(written.heldKept).toEqual([]);
      expect(await profileOf(storage, NEWER)).not.toHaveProperty("heldKept");
      expect(await profileOf(storage, OLDER)).toMatchObject({ state: "retired" });
    });
  });

  it.each([
    ["the rule it restates was retired", OLDER],
    ["the rule it gives was retired", NEWER],
  ])("refuses a restatement when, after its plan, %s (ADR-0938)", async (_case, retired) => {
    const root = await storeWithOlderRule();
    await withStore(root, async (storage) => {
      if (retired === NEWER)
        await writeOwnerKnowledgeRule(storage, {
          statementId: "kinstruction_orca_stated",
          ruleId: NEWER,
          text: newerText,
          supersedes: [],
        });
      await changeKnowledgeRule(storage, {
        ruleId: retired,
        request: {
          kind: "state",
          toState: "retired",
          reason: "owner_said",
          by: "owner",
          evidenceRefs: [],
        },
      });
      const { version } = readKnowledgeStore(storage);
      await expect(
        writeOwnerKnowledgeRule(storage, {
          statementId: "kinstruction_orca_restated",
          ruleId: NEWER,
          text: newerText,
          supersedes: [OLDER],
          restates: OLDER,
        }),
      ).rejects.toMatchObject({ code: "knowledge_write_raced" });
      // Nothing was written, so the next plan decides on the rules as they are.
      expect(readKnowledgeStore(storage).version).toBe(version);
      expect(await profileOf(storage, retired)).toMatchObject({ state: "retired" });
    });
  });

  it("does not list a rule a newer statement replaced by name as merged", async () => {
    const root = await storeWithOlderRule();
    await withStore(root, async (storage) => {
      await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_orca_named",
        ruleId: NEWER,
        text: newerText,
        supersedes: [OLDER],
      });
      expect(await profileOf(storage, NEWER)).not.toHaveProperty("mergedFrom");
    });
  });
});

describe("what intake reports of the rules it held", () => {
  it("names the reasons the store recorded, and on the repository route the check's, else check_not_run", () => {
    const unchecked = `rule_${"c".repeat(24)}`;
    expect(
      heldAfterApply([{ ruleId: OLDER, reason: "unrelated" }], {
        heldReplacementPaths: [heldPath, `docs/instructions/generated/${unchecked}.md`],
      }),
    ).toEqual([
      { ruleId: OLDER, reason: "unrelated" },
      { ruleId: unchecked, reason: "check_not_run" },
    ]);
    expect(
      heldAfterApply([{ ruleId: OLDER, reason: "unrelated" }], {
        heldReplacementPaths: [heldPath],
        heldReplacementKept: [{ ruleId: OLDER, reason: "rule_changed" }],
      }),
    ).toEqual([{ ruleId: OLDER, reason: "rule_changed" }]);
    const output = formatIntake(
      {
        ...EMPTY_INTAKE_RESULT,
        status: "applied",
        ruleId: NEWER,
        targetPath: `docs/instructions/generated/${NEWER}.md`,
        heldReplacementPaths: [heldPath],
        heldReplacementKept: [{ ruleId: OLDER, reason: "scope_not_shared" }],
        reasonIds: [],
      },
      null,
    );
    expect(output).toContain(
      `kept, not named as replaced: ${heldPath} (conflict check: ${OLDER} scope_not_shared); retire one with lervo knowledge instruction retire <rule-id>`,
    );
  });
});
