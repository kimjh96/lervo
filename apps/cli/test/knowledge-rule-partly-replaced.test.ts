import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleProfileItemId,
  serializeKnowledgeRuleProfile,
  sha256,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";
import {
  changeKnowledgeRule,
  checkHeldReplacements,
  MAXIMUM_RULES_CHECKED,
  readDeliverableKnowledgeRules,
  readKnowledgeRule,
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  readStoreInstructionPlanning,
  restoreKnowledgeRule,
  writeKnowledge,
  writeOwnerKnowledgeRule,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatKnowledgeRule } from "../src/knowledge-store-format.js";
import { migrateRulesToStore, storeCommandRepository } from "./knowledge-store-command-fixture.js";

// pli_e9825446: on 2026-12-28 axli's rule_5286 set aside one sentence of the safety rule rule_1c43
// for two calculations, and the check could only end rule_1c43 whole. For 86 seconds no agent was
// told that every program is verified before it reaches the machine.
const SAFETY = "rule_1c43daf5f17dfb893f95abc5";
const DEFLECTION = "rule_5286fdde1d502b6e5dd754af";
const THIRD = `rule_${"d".repeat(24)}`;
const VERIFIED = "Every NC passes an independent verifier that shares no code with the generator.";
const UNKNOWN =
  "An unknown fact is used only when a value exists that is safe even in the worst case and has a source, and it is stated on the setup sheet.";
const ASK = "If no such value exists, ask once.";
const EXCEPTION =
  "For these two, even when no worst-case value exists, the values are used and written on the setup sheet as assumptions.";
const safetyText = `# Safety: no unverified NC to the machine\n\n- ${VERIFIED}\n- ${UNKNOWN} ${ASK} Never assume silently.\n`;
const deflectionText = `# Wall deflection and chatter acceptance\n\nChatter passes when the cutting conditions are within the tool manufacturer's recommended conditions. ${EXCEPTION}\n`;
const checkRef = sha256("a check");

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let home = "";
beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-rule-partly-state-"));
  roots.push(home);
  process.env.LERVO_USER_STATE_DIRECTORY = home;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A store that holds the safety rule in force, and what each test does with it. */
async function withSafetyRule(
  run: (scene: Awaited<ReturnType<typeof sceneOf>>) => Promise<void>,
): Promise<void> {
  const root = await storeCommandRepository(roots, safetyText);
  await migrateRulesToStore(root, new Map([[SAFETY, safetyText]]), home);
  const storage = await openKnowledgeStoreStorage(root, { home });
  try {
    await run(await sceneOf(root, storage));
  } finally {
    await storage.close();
  }
}

async function sceneOf(root: string, storage: KnowledgeStoreStorage) {
  const profile = (ruleId: string) =>
    readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), ruleId);
  let statement = 0;
  const write = (
    ruleId: string,
    text: string,
    more: Partial<Parameters<typeof writeOwnerKnowledgeRule>[1]> = {},
  ) =>
    writeOwnerKnowledgeRule(storage, {
      statementId: `kinstruction_partly_${(statement += 1)}`,
      ruleId,
      text,
      supersedes: [],
      ...more,
    });
  const replacing = (sentences = [UNKNOWN, ASK], olderText = safetyText) => ({
    checkedReplacedParts: [
      { ruleId: SAFETY, olderContentHash: sha256(olderText), sentences, checkRef },
    ],
  });
  return {
    root,
    storage,
    profile,
    write,
    replacing,
    /** The deflection rule stated, the safety rule replaced in part. */
    stated: () => write(DEFLECTION, deflectionText, replacing()),
    /** The replaced parts delivery gives the safety rule with now. */
    async delivered() {
      const { rules } = await readDeliverableKnowledgeRules(storage, root);
      const safety = rules.find((entry) => entry.ruleId === SAFETY);
      expect(safety).toMatchObject({ text: safetyText, state: "active" });
      return safety!.replacedParts ?? [];
    },
    end: (ruleId: string) =>
      changeKnowledgeRule(storage, {
        ruleId,
        request: {
          kind: "state",
          toState: "retired",
          reason: "owner_said",
          by: "owner",
          evidenceRefs: [],
        },
      }),
    /** What a statement brings when the check found that it merges the deflection rule. */
    merging: () => ({
      checkedSupersedes: [
        {
          ruleId: DEFLECTION,
          olderContentHash: sha256(deflectionText),
          reason: "merged" as const,
          evidenceRefs: [checkRef],
        },
      ],
    }),
    /** What a statement brings when the check found that it ends `ruleId`, stated with `text`. */
    ending: (ruleId: string, text: string, reason: "merged" | "newer_statement") => ({
      ruleId,
      olderContentHash: sha256(text),
      reason,
      evidenceRefs: [checkRef],
    }),
    /** Stores a profile as given, for a state no single statement leaves. */
    async writeProfile(next: StoredKnowledgeRuleProfile) {
      const bytes = serializeKnowledgeRuleProfile(next);
      const contentHash = sha256(bytes);
      const itemId = knowledgeRuleProfileItemId(next.ruleId);
      const written = await writeKnowledge(storage, {
        request: {
          requestId: `kwr_${String((statement += 1)).padStart(24, "a")}`,
          origin: "owner",
          baseVersion: readKnowledgeStore(storage).version,
          afterRequestIds: [],
          changes: [{ itemId, kind: "rule_profile", contentHash }],
        },
        contents: new Map([[contentHash, bytes]]),
        writer: "local",
        whileStoreAuthority: true,
      });
      expect(written.outcome).toBe("publish");
    },
    /** Removes the stored content of the rule's profile, so it cannot be read. */
    async loseProfile(ruleId: string) {
      const digest = readKnowledgeStore(storage)
        .items.get(knowledgeRuleProfileItemId(ruleId))!
        .contentHash.slice("sha256:".length);
      const files = (await readdir(home, { recursive: true })).filter((path) =>
        path.replaceAll("/", "").endsWith(digest),
      );
      expect(files).toHaveLength(1);
      await rm(resolve(home, files[0]!));
    },
    /** The state changes the store recorded for a rule. */
    stateChanges: (ruleId: string) =>
      storage.events
        .list({ afterSeq: 0, limit: 500, types: ["knowledge.rule.state_changed"] })
        .map((event) => event.payload)
        .filter((payload) => payload.ruleId === ruleId),
    shown: async (ruleId: string) =>
      formatKnowledgeRule((await readKnowledgeRule(storage, root, ruleId))!, null),
  };
}

const pathOf = (ruleId: string) => `docs/instructions/generated/${ruleId}.md`;

const partBy = (by: string, sentences = [UNKNOWN, ASK]) => ({
  by,
  sentences,
  checkRef: expect.any(String) as string,
});

describe("a statement that replaces part of an older rule leaves the rest in force", () => {
  it("replays rule_5286 over rule_1c43: the safety rule stays, with the two sentences marked", async () => {
    await withSafetyRule(async (scene) => {
      const store = await readStoreInstructionPlanning(scene.root);
      const checked = await checkHeldReplacements({
        newer: { ruleId: DEFLECTION, text: deflectionText },
        subjects: { heldPaths: [pathOf(SAFETY)], endingPaths: [], store: store! },
        ask: async () => ({
          status: "answered",
          value: {
            schemaVersion: 2,
            sharedScope: true,
            relation: "contradict",
            citations: [
              { rule: "older", sentence: UNKNOWN },
              { rule: "older", sentence: ASK },
              { rule: "newer", sentence: EXCEPTION },
            ],
            olderRemains: [VERIFIED],
          },
        }),
      });
      if (checked.status !== "checked") throw new Error(checked.status);
      expect(checked).toMatchObject({ supersedes: [], kept: [] });
      const written = await scene.write(DEFLECTION, deflectionText, {
        checkedSupersedes: checked.supersedes,
        checkedReplacedParts: checked.replacedParts,
        held: { ruleIds: [SAFETY], checkedKept: checked.kept },
      });
      expect(written).toMatchObject({
        outcome: "publish",
        partlyReplacedRuleIds: [SAFETY],
        checkedSupersededRuleIds: [],
        heldKept: [],
      });
      expect(await scene.delivered()).toEqual([partBy(DEFLECTION)]);
      expect(await scene.shown(SAFETY)).toContain(
        `Replaced in part by ${DEFLECTION}, only where the two differ: "${UNKNOWN}", "${ASK}"`,
      );
      expect(await scene.shown(DEFLECTION)).toContain(`Replaces part of: ${SAFETY}`);
    });
  });

  it("leaves a rule whose text changed after the check whole, and records why", async () => {
    await withSafetyRule(async (scene) => {
      const written = await scene.write(DEFLECTION, deflectionText, {
        ...scene.replacing([UNKNOWN], `${safetyText}An older wording.\n`),
        held: { ruleIds: [SAFETY], checkedKept: [] },
      });
      expect(written.partlyReplacedRuleIds).toEqual([]);
      expect(written.heldKept).toEqual([{ ruleId: SAFETY, reason: "rule_changed" }]);
      expect(await scene.delivered()).toEqual([]);
    });
  });

  it("names no rule as partly replaced for a sentence its text does not hold", async () => {
    await withSafetyRule(async (scene) => {
      const written = await scene.write(
        DEFLECTION,
        deflectionText,
        scene.replacing(["A sentence the rule never had."]),
      );
      expect(written.partlyReplacedRuleIds).toEqual([]);
      expect(await scene.delivered()).toEqual([]);
    });
  });

  it("supersedes the whole rule when the owner named it", async () => {
    await withSafetyRule(async (scene) => {
      const written = await scene.write(DEFLECTION, deflectionText, {
        ...scene.replacing(),
        supersedes: [SAFETY],
      });
      expect(written.partlyReplacedRuleIds).toEqual([]);
      expect(await scene.profile(SAFETY)).toMatchObject({ state: "superseded" });
      expect(await scene.profile(SAFETY)).not.toHaveProperty("replacedParts");
    });
  });

  it.each(["retired", "superseded"])("changes nothing of a rule already %s", async (state) => {
    await withSafetyRule(async (scene) => {
      if (state === "retired") await scene.end(SAFETY);
      else await scene.write(THIRD, "# Another\n\nAnother rule.\n", { supersedes: [SAFETY] });
      const before = await scene.profile(SAFETY);
      const written = await scene.stated();
      expect(written).toMatchObject({ outcome: "publish", partlyReplacedRuleIds: [] });
      expect(before).toMatchObject({ state });
      expect(await scene.profile(SAFETY)).toEqual(before);
    });
  });
});

describe("what a rule shows of the parts replaced", () => {
  it("names only the later rule's own parts, and only of a rule still in force", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(THIRD, "# Another\n\nAnother rule.\n");
      expect(await scene.shown(THIRD)).not.toContain("Replaces part of");
      await scene.end(SAFETY);
      expect(await scene.shown(DEFLECTION)).not.toContain("Replaces part of");
    });
  });

  it("says the rule's own profile could not be read, instead of showing none", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      expect(await scene.shown(DEFLECTION)).not.toContain("rule_profile_unread");
      await scene.loseProfile(DEFLECTION);
      expect(await scene.shown(DEFLECTION)).toContain("rule_profile_unread: Lervo could not read");
    });
  });

  it("names an older rule only while that rule holds a part of this one in its text", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(THIRD, "# Another\n\nAnother rule.\n", scene.replacing([ASK]));
      // The older rule lost this rule's part and keeps the other one's.
      const safety = (await scene.profile(SAFETY))!;
      await scene.writeProfile({
        ...safety,
        replacedParts: [{ by: THIRD, sentences: [ASK], checkRef }],
      });
      expect(await scene.shown(DEFLECTION)).not.toContain("Replaces part of");
      expect(await scene.shown(THIRD)).toContain(`Replaces part of: ${SAFETY}`);
      await scene.writeProfile({
        ...safety,
        replacedParts: [{ by: THIRD, sentences: ["No such words."], checkRef }],
      });
      expect(await scene.shown(THIRD)).not.toContain("Replaces part of");
    });
  });

  it("shows no part replaced by a rule the store no longer holds", async () => {
    await withSafetyRule(async (scene) => {
      const safety = (await scene.profile(SAFETY))!;
      await scene.writeProfile({
        ...safety,
        replacedParts: [{ by: THIRD, sentences: [ASK], checkRef }],
      });
      const shown = await scene.shown(SAFETY);
      expect(shown).not.toContain("Replaced in part by");
      expect(shown).not.toContain("rule_relation_unread");
    });
  });

  it("keeps a part shown while the later rule's profile cannot be read", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.loseProfile(DEFLECTION);
      const shown = await scene.shown(SAFETY);
      expect(shown).toContain(`Replaced in part by ${DEFLECTION}`);
      expect(shown).toContain(`rule_relation_unread: Lervo could not read ${DEFLECTION}`);
    });
  });

  it("names an older rule it cannot read, instead of showing that it replaced nothing", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      expect(await scene.shown(DEFLECTION)).toContain(`Replaces part of: ${SAFETY}`);
      expect(await scene.shown(DEFLECTION)).not.toContain("rule_relation_unread");
      await scene.loseProfile(SAFETY);
      const shown = await scene.shown(DEFLECTION);
      expect(shown).not.toContain("Replaces part of");
      expect(shown).toContain(`rule_relation_unread: Lervo could not read ${SAFETY}`);
    });
  });

  it("names a merged rule it cannot read", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(THIRD, deflectionText, scene.merging());
      expect(await scene.shown(THIRD)).toContain(`Merged from: ${DEFLECTION}`);
      await scene.loseProfile(DEFLECTION);
      expect(await scene.shown(THIRD)).toContain(
        `rule_relation_unread: Lervo could not read ${DEFLECTION}`,
      );
    });
  });

  it("does not call a rule the store no longer holds unreadable", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.writeProfile({
        ...(await scene.profile(DEFLECTION))!,
        partlyReplaces: [SAFETY, THIRD],
      });
      const shown = await scene.shown(DEFLECTION);
      expect(shown).toContain(`Replaces part of: ${SAFETY}\n`);
      expect(shown).not.toContain("rule_relation_unread");
    });
  });

  it("keeps the rules it replaced in part when it is stated again, and shows none it ended whole", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      expect(await scene.profile(DEFLECTION)).toMatchObject({ partlyReplaces: [SAFETY] });
      const again = `${deflectionText}\nStated again.\n`;
      await scene.write(DEFLECTION, again);
      expect(await scene.shown(DEFLECTION)).toContain(`Replaces part of: ${SAFETY}`);
      await scene.write(DEFLECTION, deflectionText, { supersedes: [SAFETY] });
      expect(await scene.shown(DEFLECTION)).not.toContain("Replaces part of");
    });
  });

  it("is in force again when the owner states it though its current profile does not read", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.end(DEFLECTION);
      await scene.loseProfile(DEFLECTION);
      const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);

      await scene.write(DEFLECTION, deflectionText);

      expect(warning).toHaveBeenCalledWith(
        expect.stringMatching(`could not read the current record of ${DEFLECTION}`),
        { type: "LervoKnowledgeWarning", code: "knowledge_rule_profile_started_again" },
      );
      warning.mockRestore();
      expect(await scene.profile(DEFLECTION)).toMatchObject({
        state: "active",
        partlyReplaces: [SAFETY],
      });
      expect(await scene.delivered()).toEqual([partBy(DEFLECTION)]);
      expect(scene.stateChanges(DEFLECTION).at(-1)).toMatchObject({
        version: readKnowledgeStore(scene.storage).version,
        fromState: null,
        toState: "active",
        reason: "stated",
      });
    });
  });

  it("does not restate another rule while its own current profile does not read", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.end(DEFLECTION);
      await scene.loseProfile(DEFLECTION);

      await expect(
        scene.write(DEFLECTION, deflectionText, { supersedes: [SAFETY], restates: SAFETY }),
      ).rejects.toThrow(/no content/u);
    });
  });

  it("keeps its link to a rule it ended whole, whose mark counts again once restored", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(DEFLECTION, `${deflectionText}\nStated again.\n`, { supersedes: [SAFETY] });
      await restoreKnowledgeRule(scene.storage, { ruleId: SAFETY, restorer: { by: "owner" } });
      expect(await scene.delivered()).toEqual([partBy(DEFLECTION)]);
      const written = await scene.write(THIRD, "# Asking\n\nAsk twice.\n", {
        supersedes: [DEFLECTION],
      });
      expect(written.returnedParts).toEqual([
        { ruleId: SAFETY, by: DEFLECTION, sentences: [UNKNOWN, ASK] },
      ]);
    });
  });
});

describe("how long a part stays replaced", () => {
  it("gives the sentences back when the later rule is retired", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.end(DEFLECTION);
      expect(await scene.delivered()).toEqual([]);
      expect(await scene.shown(SAFETY)).not.toContain("Replaced in part");
      expect(await scene.shown(DEFLECTION)).not.toContain("Replaces part of");
    });
  });

  it("passes on to a rule that merges the later one", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      const written = await scene.write(THIRD, deflectionText, scene.merging());
      // Passed on, not replaced by this statement's own check.
      expect(written.partlyReplacedRuleIds).toEqual([]);
      expect(await scene.profile(DEFLECTION)).toMatchObject({ state: "superseded" });
      expect(await scene.delivered()).toEqual([partBy(THIRD)]);
      expect(await scene.shown(THIRD)).toContain(`Replaces part of: ${SAFETY}`);
      // The merged rule's own entry is gone, so restoring that rule does not bring it back.
      expect((await scene.profile(SAFETY))!.replacedParts).toEqual([partBy(THIRD)]);
    });
  });

  it("passes on to a rule that restates the later one, unless its own check says otherwise", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      const restate = { supersedes: [DEFLECTION], restates: DEFLECTION };
      await scene.write(THIRD, deflectionText, restate);
      expect(await scene.delivered()).toEqual([partBy(THIRD)]);
      const fourth = `rule_${"e".repeat(24)}`;
      await scene.write(fourth, deflectionText, {
        supersedes: [THIRD],
        restates: THIRD,
        ...scene.replacing([ASK]),
      });
      expect(await scene.delivered()).toEqual([partBy(fourth, [ASK])]);
    });
  });

  it("gives a rule no part by itself when it is restated and merges the later one", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(SAFETY, safetyText, scene.merging());
      expect(await scene.profile(DEFLECTION)).toMatchObject({ state: "superseded" });
      expect(await scene.delivered()).toEqual([]);
      expect((await scene.profile(SAFETY))!.replacedParts ?? []).not.toContainEqual(partBy(SAFETY));
    });
  });

  it("does not pass on to a rule that contradicts the later one", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(THIRD, "# No assumptions\n\nAssume nothing.\n", {
        supersedes: [DEFLECTION],
      });
      expect(await scene.delivered()).toEqual([]);
    });
  });

  it("ends when the owner restores the older rule, which was in force all along", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      const restored = () =>
        restoreKnowledgeRule(scene.storage, { ruleId: SAFETY, restorer: { by: "owner" } });
      await restored();
      expect(await scene.profile(SAFETY)).not.toHaveProperty("replacedParts");
      expect(await scene.delivered()).toEqual([]);
      const { version } = readKnowledgeStore(scene.storage);
      await restored();
      expect(readKnowledgeStore(scene.storage).version).toBe(version);
    });
  });

  it("stays when a rule that had ended is restored", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.end(SAFETY);
      await restoreKnowledgeRule(scene.storage, { ruleId: SAFETY, restorer: { by: "owner" } });
      expect(await scene.delivered()).toEqual([partBy(DEFLECTION)]);
    });
  });

  it("drops an ended rule's entry from the profile when another part is replaced", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.end(DEFLECTION);
      await scene.write(THIRD, deflectionText, scene.replacing([ASK]));
      expect((await scene.profile(SAFETY))!.replacedParts).toEqual([partBy(THIRD, [ASK])]);
    });
  });
});

// Nari, on f61d893a37: 40 seconds became 60 in part, then 90 ended the rule that said 60, and the 40
// was told again beside the 90 with nothing written about it.
describe("a statement that ends a rule which had replaced a part of an older one", () => {
  const AGAIN = "# Wall deflection\n\nNothing about deflection is assumed; stop and ask.\n";
  const returned = [{ ruleId: SAFETY, by: DEFLECTION, sentences: [UNKNOWN, ASK] }];

  it.each(["named by the owner", "ended by the check"])(
    "keeps the part replaced when the check judged the older rule too, the later rule %s",
    async (how) => {
      await withSafetyRule(async (scene) => {
        await scene.stated();
        const written = await scene.write(THIRD, AGAIN, {
          ...(how === "named by the owner"
            ? { supersedes: [DEFLECTION] }
            : {
                checkedSupersedes: [scene.ending(DEFLECTION, deflectionText, "newer_statement")],
              }),
          ...scene.replacing(),
          held: { ruleIds: [], checkedKept: [] },
        });
        expect(written).toMatchObject({
          partlyReplacedRuleIds: [SAFETY],
          returnedParts: [],
          heldKept: [],
        });
        expect(await scene.delivered()).toEqual([partBy(THIRD)]);
        expect(await scene.profile(THIRD)).not.toHaveProperty("returnedParts");
      });
    },
  );

  it.each(["check_failed", "unrelated", undefined] as const)(
    "says which sentences hold again when the check of the older rule gave: %s",
    async (reason) => {
      await withSafetyRule(async (scene) => {
        await scene.stated();
        const written = await scene.write(THIRD, AGAIN, {
          supersedes: [DEFLECTION],
          held: {
            ruleIds: [],
            checkedKept: reason === undefined ? [] : [{ ruleId: SAFETY, reason }],
          },
        });
        expect(written.returnedParts).toEqual(returned);
        expect(written.heldKept).toEqual([{ ruleId: SAFETY, reason: reason ?? "check_not_run" }]);
        expect(await scene.profile(THIRD)).toMatchObject({ returnedParts: returned });
        expect(await scene.delivered()).toEqual([]);
        expect(await scene.shown(THIRD)).toContain(
          `Held again when stated: "${UNKNOWN}", "${ASK}" in ${SAFETY}, since the rule that had replaced it, ${DEFLECTION}, ended`,
        );
      });
    },
  );

  it("names only the sentences its own check did not find replaced", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      const written = await scene.write(THIRD, AGAIN, {
        supersedes: [DEFLECTION],
        ...scene.replacing([ASK]),
      });
      expect(written.returnedParts).toEqual([
        { ruleId: SAFETY, by: DEFLECTION, sentences: [UNKNOWN] },
      ]);
      expect(await scene.delivered()).toEqual([partBy(THIRD, [ASK])]);
    });
  });

  it("names no sentence another rule in force still replaces, nor one of a rule that ended", async () => {
    const fourth = `rule_${"e".repeat(24)}`;
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(fourth, "# Asking\n\nAsk twice.\n", scene.replacing([ASK]));
      const written = await scene.write(THIRD, AGAIN, { supersedes: [DEFLECTION] });
      expect(written.returnedParts).toEqual([
        { ruleId: SAFETY, by: DEFLECTION, sentences: [UNKNOWN] },
      ]);
    });
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.end(SAFETY);
      const written = await scene.write(THIRD, AGAIN, { supersedes: [DEFLECTION] });
      expect(written.returnedParts).toEqual([]);
    });
  });

  it("does not carry the record into the rule's next statement", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(THIRD, AGAIN, { supersedes: [DEFLECTION] });
      await scene.write(THIRD, `${AGAIN}Then wait.\n`);
      expect(await scene.profile(THIRD)).not.toHaveProperty("returnedParts");
    });
  });

  it("changes nothing when the same text is stated again", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      const more = { supersedes: [DEFLECTION] };
      await scene.write(THIRD, AGAIN, more);
      const again = await scene.write(THIRD, AGAIN, more);
      expect(again).toMatchObject({ outcome: "unchanged", returnedParts: returned });
      expect(await scene.profile(THIRD)).toMatchObject({ returnedParts: returned });
    });
  });

  it("returns nothing of a rule that another rule ended before, when it is stated again", async () => {
    const fourth = `rule_${"e".repeat(24)}`;
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(THIRD, AGAIN);
      await scene.write(fourth, "# Asking\n\nAsk twice.\n", { supersedes: [DEFLECTION] });
      const again = await scene.write(THIRD, AGAIN);
      expect(again).toMatchObject({ outcome: "unchanged", returnedParts: [] });
    });
  });

  it("keeps what a rule replaced while that rule's profile cannot be read", async () => {
    await withSafetyRule(async (scene) => {
      await scene.write(DEFLECTION, deflectionText, scene.replacing([UNKNOWN]));
      await scene.loseProfile(DEFLECTION);
      const written = await scene.write(THIRD, AGAIN, scene.replacing([ASK]));
      expect(written.returnedParts).toEqual([]);
      expect((await scene.profile(SAFETY))!.replacedParts).toEqual([
        partBy(DEFLECTION, [UNKNOWN]),
        partBy(THIRD, [ASK]),
      ]);
    });
  });

  it("keeps the ended rule's part on record, so it holds again when that rule is restored", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(THIRD, AGAIN, { supersedes: [DEFLECTION], ...scene.replacing([ASK]) });
      expect(await scene.delivered()).toEqual([partBy(THIRD, [ASK])]);
      expect((await scene.profile(SAFETY))!.replacedParts).toEqual([
        partBy(DEFLECTION),
        partBy(THIRD, [ASK]),
      ]);
      await restoreKnowledgeRule(scene.storage, { ruleId: DEFLECTION, restorer: { by: "owner" } });
      expect(await scene.delivered()).toEqual([partBy(DEFLECTION), partBy(THIRD, [ASK])]);
    });
  });

  it("is stored though the profile of a rule it has nothing to do with cannot be read", async () => {
    const other = `rule_${"e".repeat(24)}`;
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(other, "# Asking\n\nAsk twice.\n");
      await scene.loseProfile(other);
      const written = await scene.write(THIRD, AGAIN, { supersedes: [DEFLECTION] });
      expect(written).toMatchObject({ outcome: "publish", returnedParts: returned });
    });
  });

  it("records why a judged rule stays though none of its sentences came back", async () => {
    const other = `rule_${"e".repeat(24)}`;
    await withSafetyRule(async (scene) => {
      await scene.write(DEFLECTION, deflectionText, scene.replacing([ASK]));
      await scene.write(other, "# Asking\n\nAsk twice.\n", scene.replacing([ASK]));
      const written = await scene.write(THIRD, AGAIN, {
        supersedes: [DEFLECTION],
        held: { ruleIds: [], checkedKept: [{ ruleId: SAFETY, reason: "unrelated" }] },
      });
      expect(written).toMatchObject({
        returnedParts: [],
        heldKept: [{ ruleId: SAFETY, reason: "unrelated" }],
      });
    });
  });

  it("is not stored while an older rule the ended rule links to cannot be read", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.loseProfile(SAFETY);
      const { version } = readKnowledgeStore(scene.storage);
      await expect(scene.write(THIRD, AGAIN, { supersedes: [DEFLECTION] })).rejects.toThrow();
      expect(readKnowledgeStore(scene.storage).version).toBe(version);
    });
  });

  it("finds the older rule however many rules the ended one lists after it", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      const later = Array.from(
        { length: 80 },
        (_, index) => `rule_${index.toString(16).padStart(24, "0")}`,
      );
      const stored = (await scene.profile(DEFLECTION))!;
      await scene.writeProfile({ ...stored, partlyReplaces: [SAFETY, ...later] });
      await scene.write(DEFLECTION, `${deflectionText}\nStated again.\n`);
      const written = await scene.write(THIRD, AGAIN, { supersedes: [DEFLECTION] });
      expect(written.returnedParts).toEqual(returned);
    });
  });
});

describe("a statement that merges rules which had replaced parts of an older one", () => {
  const FOURTH = `rule_${"e".repeat(24)}`;
  const askText = "# Asking\n\nAsk twice.\n";

  it("takes over the parts of both, each with the check that found it", async () => {
    await withSafetyRule(async (scene) => {
      await scene.write(DEFLECTION, deflectionText, scene.replacing([UNKNOWN]));
      await scene.write(FOURTH, askText, scene.replacing([ASK]));
      await scene.write(THIRD, `${deflectionText}\n${askText}`, {
        checkedSupersedes: [
          scene.ending(DEFLECTION, deflectionText, "merged"),
          scene.ending(FOURTH, askText, "merged"),
        ],
      });
      expect(await scene.delivered()).toEqual([partBy(THIRD, [UNKNOWN]), partBy(THIRD, [ASK])]);
      const shown = await scene.shown(SAFETY);
      expect(shown.match(/Replaced in part by/g)).toHaveLength(1);
      expect(shown).toContain(`"${UNKNOWN}", "${ASK}"`);
    });
  });

  it("keeps what it had replaced itself when it takes over another rule's part", async () => {
    await withSafetyRule(async (scene) => {
      await scene.write(THIRD, askText, scene.replacing([ASK]));
      await scene.write(DEFLECTION, deflectionText, scene.replacing([UNKNOWN]));
      const written = await scene.write(THIRD, `${askText}${EXCEPTION}\n`, scene.merging());
      expect(written.returnedParts).toEqual([]);
      expect(await scene.delivered()).toEqual([partBy(THIRD, [ASK]), partBy(THIRD, [UNKNOWN])]);
    });
  });

  it("marks every sentence when together they are more than one check can cite", async () => {
    const lines = Array.from({ length: 12 }, (_, at) => `Budget ${at + 1} is ${at + 40} seconds.`);
    const many = `# Budgets\n\n${lines.map((line) => `- ${line}`).join("\n")}\n- ${VERIFIED}\n`;
    await withSafetyRule(async (scene) => {
      await scene.write(SAFETY, many);
      await scene.write(DEFLECTION, deflectionText, scene.replacing(lines.slice(0, 8), many));
      await scene.write(FOURTH, askText, scene.replacing(lines.slice(6), many));
      await scene.write(THIRD, `${deflectionText}\n${askText}`, {
        checkedSupersedes: [
          scene.ending(DEFLECTION, deflectionText, "merged"),
          scene.ending(FOURTH, askText, "merged"),
        ],
      });
      const { rules } = await readDeliverableKnowledgeRules(scene.storage, scene.root);
      const parts = rules.find((entry) => entry.ruleId === SAFETY)!.replacedParts!;
      expect(parts.map((part) => part.by)).toEqual([THIRD, THIRD]);
      expect(parts.flatMap((part) => part.sentences)).toEqual(lines);
    });
  });

  it("lists the newest 64 of the rules merged into it", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(THIRD, "# Asking\n\nAsk once.\n");
      const merged = Array.from(
        { length: 64 },
        (_, index) => `rule_${(index + 1).toString(16).padStart(24, "0")}`,
      );
      await scene.writeProfile({ ...(await scene.profile(THIRD))!, mergedFrom: merged });
      await scene.write(THIRD, "# Asking\n\nAsk once, always.\n", scene.merging());
      expect((await scene.profile(THIRD))!.mergedFrom).toEqual([...merged.slice(1), DEFLECTION]);
    });
  });

  it("leaves the same parts when the same statement is written again", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(THIRD, deflectionText, scene.merging());
      const before = await scene.profile(SAFETY);
      const again = await scene.write(THIRD, deflectionText, scene.merging());
      expect(again.returnedParts).toEqual([]);
      expect(await scene.profile(SAFETY)).toEqual(before);
    });
  });
});

describe("which rules a statement is judged with", () => {
  const FIFTH = `rule_${"f".repeat(24)}`;
  const contradicted = (more: Record<string, unknown> = {}) => ({
    schemaVersion: 2,
    sharedScope: true,
    relation: "contradict",
    citations: [],
    olderRemains: [],
    ...more,
  });

  /** Judges `text` as THIRD; `answers` gives each older text's answer by its first line. */
  const judge = async (
    scene: { root: string },
    paths: { heldPaths?: string[]; endingPaths?: string[] },
    answers: (older: string) => unknown,
  ) => {
    const store = (await readStoreInstructionPlanning(scene.root))!;
    const asked: string[] = [];
    const checked = await checkHeldReplacements({
      newer: { ruleId: THIRD, text: "# Now\n\nThe new words.\n" },
      subjects: { heldPaths: [], endingPaths: [], ...paths, store },
      ask: async ({ request }) => {
        const sent = JSON.stringify(request);
        asked.push(sent);
        return { status: "answered", value: answers(sent) };
      },
    });
    return { asked, checked };
  };
  const ends = (sentence: string) =>
    contradicted({
      citations: [
        { rule: "older", sentence },
        { rule: "newer", sentence: "The new words." },
      ],
    });

  it("judges the older rule a named ending rule had replaced in part, though nothing is held", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      const { asked, checked } = await judge(scene, { endingPaths: [pathOf(DEFLECTION)] }, () =>
        contradicted({
          citations: [
            { rule: "older", sentence: ASK },
            { rule: "newer", sentence: "The new words." },
          ],
          olderRemains: [VERIFIED],
        }),
      );
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain(VERIFIED);
      expect(checked).toMatchObject({ replacedParts: [{ ruleId: SAFETY, sentences: [ASK] }] });
    });
  });

  it("judges it too when the check itself ends the held rule, and not when it merges it", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      const held = { heldPaths: [pathOf(DEFLECTION)] };
      const answer = (older: string) => ends(older.includes(VERIFIED) ? ASK : EXCEPTION);
      const ended = await judge(scene, held, answer);
      expect(ended.asked).toHaveLength(2);
      expect(ended.checked).toMatchObject({
        supersedes: [
          { ruleId: DEFLECTION, reason: "newer_statement" },
          { ruleId: SAFETY, reason: "newer_statement" },
        ],
      });
      const merged = await judge(scene, held, () => ({
        ...ends(EXCEPTION),
        relation: "repeat",
      }));
      expect(merged.asked).toHaveLength(1);
      expect(merged.checked).toMatchObject({ supersedes: [{ reason: "merged" }] });
    });
  });

  it("follows a rule replaced in part, asks of each rule once, and never of an ending one", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      await scene.write(FIFTH, "# Fifth\n\nThe fifth rule.\n", {
        checkedReplacedParts: [
          {
            ruleId: DEFLECTION,
            olderContentHash: sha256(deflectionText),
            sentences: [EXCEPTION],
            checkRef,
          },
        ],
      });
      const answer = (older: string) =>
        older.includes("The fifth rule.")
          ? ends("The fifth rule.")
          : older.includes(EXCEPTION)
            ? { ...ends(EXCEPTION), olderRemains: ["Chatter passes"] }
            : ends(ASK);
      const all = await judge(scene, { heldPaths: [pathOf(FIFTH), pathOf(SAFETY)] }, answer);
      expect(all.asked).toHaveLength(3);
      expect(all.checked).toMatchObject({ replacedParts: [{ ruleId: DEFLECTION }] });
      const named = await judge(
        scene,
        { heldPaths: [pathOf(FIFTH)], endingPaths: [pathOf(DEFLECTION)] },
        answer,
      );
      expect(named.asked).toHaveLength(2);
      expect(named.asked.some((sent) => sent.includes(EXCEPTION))).toBe(false);
      const both = await judge(
        scene,
        { endingPaths: [pathOf(DEFLECTION), pathOf(SAFETY)] },
        answer,
      );
      expect(both.asked).toEqual([]);
    });
  });

  it("does not judge a rule that stays beside the statement's kept rule", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      const { asked, checked } = await judge(scene, { heldPaths: [pathOf(DEFLECTION)] }, () =>
        contradicted({ relation: "unrelated" }),
      );
      expect(asked).toHaveLength(1);
      expect(checked).toMatchObject({ kept: [{ ruleId: DEFLECTION, reason: "unrelated" }] });
    });
  });

  it("never judges the statement's own rule, which it may say again", async () => {
    await withSafetyRule(async (scene) => {
      await scene.write(THIRD, safetyText);
      await scene.write(DEFLECTION, deflectionText, {
        checkedReplacedParts: [
          { ruleId: THIRD, olderContentHash: sha256(safetyText), sentences: [ASK], checkRef },
        ],
      });
      const { asked } = await judge(scene, { endingPaths: [pathOf(DEFLECTION)] }, () => null);
      expect(asked).toEqual([]);
    });
  });

  it("asks at most the bound, whatever the number of linked rules", async () => {
    const ids = Array.from({ length: MAXIMUM_RULES_CHECKED + 2 }, (_, at) =>
      pathOf(`rule_${String(at).padStart(24, "0")}`),
    );
    let asked = 0;
    const checked = await checkHeldReplacements({
      newer: { ruleId: THIRD, text: "# Now\n\nThe new words.\n" },
      subjects: {
        heldPaths: [],
        endingPaths: [pathOf(DEFLECTION)],
        store: {
          readRule: async () => "# Older\n\nOlder words.\n",
          partsNote: () => "",
          partlyReplacedBy: () => ids,
        },
      },
      ask: async () => {
        asked += 1;
        return { status: "answered", value: contradicted({ relation: "unrelated" }) };
      },
    });
    expect(asked).toBe(MAXIMUM_RULES_CHECKED);
    expect(checked).toMatchObject({ status: "checked" });
  });
});
