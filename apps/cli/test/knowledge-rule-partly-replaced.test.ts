import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import { knowledgeRuleProfileItemId, sha256 } from "@lervo/repository-knowledge";
import {
  changeKnowledgeRule,
  checkHeldReplacements,
  readDeliverableKnowledgeRules,
  readKnowledgeRule,
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  readStoreInstructionPlanning,
  restoreKnowledgeRule,
  writeOwnerKnowledgeRule,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
    shown: async (ruleId: string) =>
      formatKnowledgeRule((await readKnowledgeRule(storage, root, ruleId))!, null),
  };
}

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
        heldPaths: [`docs/instructions/generated/${SAFETY}.md`],
        readRule: store!.readRule,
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
      expect(await scene.shown(SAFETY)).toContain(`Replaced in part by ${DEFLECTION}`);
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

  it("keeps a part shown while the later rule's profile cannot be read", async () => {
    await withSafetyRule(async (scene) => {
      await scene.stated();
      const { items } = readKnowledgeStore(scene.storage);
      const digest = items
        .get(knowledgeRuleProfileItemId(DEFLECTION))!
        .contentHash.slice("sha256:".length);
      const files = (await readdir(home, { recursive: true })).filter((path) =>
        path.replaceAll("/", "").endsWith(digest),
      );
      expect(files).toHaveLength(1);
      await rm(resolve(home, files[0]!));
      expect(await scene.shown(SAFETY)).toContain(`Replaced in part by ${DEFLECTION}`);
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
      await scene.write(THIRD, deflectionText, {
        checkedSupersedes: [
          {
            ruleId: DEFLECTION,
            olderContentHash: sha256(deflectionText),
            reason: "merged",
            evidenceRefs: [checkRef],
          },
        ],
      });
      expect(await scene.profile(DEFLECTION)).toMatchObject({ state: "superseded" });
      expect(await scene.delivered()).toEqual([partBy(THIRD)]);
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
      await scene.write(SAFETY, safetyText, {
        checkedSupersedes: [
          {
            ruleId: DEFLECTION,
            olderContentHash: sha256(deflectionText),
            reason: "merged",
            evidenceRefs: [checkRef],
          },
        ],
      });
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
