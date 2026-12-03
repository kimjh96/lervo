// ADR-0708's condition: before the way back to rule files is removed, a test proves the
// store-side undo on a copy. A repository with owner rules moves, the store changes them, the
// undo uses only the byte backup and the store, and every rule comes back with no rule lost.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  checkKnowledgeStoreMigrationBackup,
  knowledgeStoreBackupWhole,
} from "../src/knowledge-store-migration-backup-check.js";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
} from "../src/knowledge-store-migration.js";
import { restoreKnowledgeRuleTextFromBackup } from "../src/knowledge-store-migration-backup-restore.js";
import { changeKnowledgeRule, restoreKnowledgeRule } from "../src/knowledge-rule-changes.js";
import { readKnowledgeContent, readKnowledgeStore } from "../src/knowledge-store.js";
import {
  extra,
  extraPath,
  fixture,
  git,
  removeKnowledgeStoreMigrationFixtures,
  ruleId,
  rulePath,
  ruleText,
  storeWrite,
  write,
} from "./knowledge-store-migration-fixture.js";

const extraText = ruleText.replaceAll(ruleId, extra).replace("Keep replies short", "Cite sources");

let home: string;
let previousHome: string | undefined;

// The backup goes under the user state directory; each test gets its own, never the real one.
beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-backup-home-"));
  previousHome = process.env.LERVO_USER_STATE_DIRECTORY;
  process.env.LERVO_USER_STATE_DIRECTORY = home;
});

afterEach(async () => {
  if (previousHome === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = previousHome;
  await removeKnowledgeStoreMigrationFixtures();
  await rm(home, { recursive: true, force: true });
});

/** Moves a checkout that holds two owner rules; returns the plan and the pre-move rule bytes. */
async function moved() {
  const setup = await fixture();
  await write(setup.checkout, extraPath, extraText);
  git(setup.checkout, "add", "-A");
  git(setup.checkout, "commit", "--quiet", "-m", "docs: add a second owner rule");
  git(setup.checkout, "push", "--quiet", "origin", "main");
  const before = new Map(
    await Promise.all(
      [rulePath, extraPath].map(
        async (path) => [path, await readFile(join(setup.checkout, path))] as const,
      ),
    ),
  );
  const planned = await planKnowledgeStoreMigration(setup.context, { record: true });
  await applyKnowledgeStoreMigration(setup.context, { planId: planned.plan.planId });
  return { ...setup, planId: planned.plan.planId, before };
}

async function storeRuleBytes(
  storage: Awaited<ReturnType<typeof fixture>>["storage"],
  id: string,
): Promise<Buffer> {
  const item = readKnowledgeStore(storage).items.get(id)!;
  return Buffer.from(await readKnowledgeContent(storage, item.contentHash));
}

describe("the store-side undo of a one-way move (ADR-0708)", () => {
  it("finds every backed-up file whole and every moved rule unchanged right after the move", async () => {
    const { storage, planId } = await moved();
    const check = await checkKnowledgeStoreMigrationBackup(storage, { planId });
    expect(check.directory.startsWith(home)).toBe(true);
    expect(knowledgeStoreBackupWhole(check)).toBe(true);
    expect(check.files.map((file) => file.path)).toEqual(
      expect.arrayContaining([rulePath, extraPath]),
    );
    expect(check.rules.map((rule) => [rule.ruleId, rule.text, rule.state])).toEqual([
      [ruleId, "unchanged", "active"],
      [extra, "unchanged", "active"],
    ]);
  });

  it("returns every rule the store changed after the move to its pre-move bytes and state", async () => {
    const { storage, planId, before } = await moved();

    // After the move the owner retires one rule and states the other in other words.
    await changeKnowledgeRule(storage, {
      ruleId,
      request: {
        kind: "state",
        toState: "retired",
        reason: "owner_said",
        by: "owner",
        evidenceRefs: [],
      },
    });
    const restated = new TextEncoder().encode(extraText.replace("Reply in two", "Reply in three"));
    await storeWrite(storage, "owner", [{ itemId: extra, kind: "owner_rule", bytes: restated }]);
    const changed = await checkKnowledgeStoreMigrationBackup(storage, { planId });
    expect(changed.rules.map((rule) => [rule.ruleId, rule.text, rule.state])).toEqual([
      [ruleId, "unchanged", "retired"],
      [extra, "changed", "active"],
    ]);

    // The undo: the rule's state comes back with `lervo knowledge rules restore`, and the text
    // with `lervo knowledge rules restore --text-from-backup`, from the byte backup.
    await restoreKnowledgeRule(storage, { ruleId, restorer: { by: "owner" } });
    await restoreKnowledgeRuleTextFromBackup(storage, {
      ruleId: extra,
      planId,
      restorer: { by: "owner" },
    });
    const backedUp = new Uint8Array(await readFile(join(changed.directory, "files", extraPath)));

    const undone = await checkKnowledgeStoreMigrationBackup(storage, { planId });
    expect(undone.rules.map((rule) => [rule.ruleId, rule.text, rule.state])).toEqual([
      [ruleId, "unchanged", "active"],
      [extra, "unchanged", "active"],
    ]);
    // No rule lost: as many rules as before the move, each byte for byte its pre-move file.
    const ownerRules = [...readKnowledgeStore(storage).items.values()].filter(
      (item) => item.kind === "owner_rule",
    );
    expect(ownerRules).toHaveLength(before.size);
    expect(await storeRuleBytes(storage, ruleId)).toEqual(before.get(rulePath));
    expect(await storeRuleBytes(storage, extra)).toEqual(before.get(extraPath));
    expect(sha256(new Uint8Array(before.get(extraPath)!))).toBe(sha256(backedUp));
  });

  it("reports a backed-up file that changed or went missing, and never passes it", async () => {
    const { storage, planId } = await moved();
    const { directory } = await checkKnowledgeStoreMigrationBackup(storage, { planId });
    await writeFile(join(directory, "files", rulePath), "tampered\n");
    await rm(join(directory, "files", extraPath));
    const check = await checkKnowledgeStoreMigrationBackup(storage, { planId });
    expect(knowledgeStoreBackupWhole(check)).toBe(false);
    expect(
      check.files
        .filter((file) => file.state !== "ok")
        .map((file) => [file.path, file.state])
        .sort(),
    ).toEqual([
      [rulePath, "changed"],
      [extraPath, "missing"],
    ]);
  });

  it("reports a backup without its manifest as not whole", async () => {
    const { storage, planId } = await moved();
    const { directory } = await checkKnowledgeStoreMigrationBackup(storage, { planId });
    await rm(join(directory, "manifest.json"));
    const check = await checkKnowledgeStoreMigrationBackup(storage, { planId });
    expect(check.manifestPresent).toBe(false);
    expect(knowledgeStoreBackupWhole(check)).toBe(false);
  });

  it("reports an unreadable manifest as not whole instead of throwing", async () => {
    const { storage, planId } = await moved();
    const { directory } = await checkKnowledgeStoreMigrationBackup(storage, { planId });
    await writeFile(join(directory, "manifest.json"), "{");
    const check = await checkKnowledgeStoreMigrationBackup(storage, { planId });
    expect(check.manifestPresent).toBe(false);
    expect(knowledgeStoreBackupWhole(check)).toBe(false);
  });

  it("refuses a plan the store never recorded", async () => {
    const { storage } = await moved();
    await expect(
      checkKnowledgeStoreMigrationBackup(storage, { planId: "kmp_000000000000000000000000" }),
    ).rejects.toMatchObject({ code: "knowledge_store_migration_plan_unknown" });
  });
});
