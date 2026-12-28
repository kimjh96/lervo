// A migration from the checkout's own main deletes the moved files at once, so a failed check must
// stop it before the cleanup commit (pli_b0304b57). The pure check's answer is replaced: a store
// the import just wrote matches its plan.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { applyKnowledgeStoreMigration } from "../src/knowledge-store-migration.js";
import {
  extra,
  extraPath,
  fixture,
  git,
  removeKnowledgeStoreMigrationFixtures,
  ruleId,
  ruleText,
  write,
} from "./knowledge-store-migration-fixture.js";

const check = vi.hoisted(() => ({ storeBytesFail: true }));
vi.mock("@lervo/repository-knowledge", async (importOriginal) => {
  const original = await importOriginal<typeof import("@lervo/repository-knowledge")>();
  return {
    ...original,
    checkKnowledgeStoreMigration: (
      ...input: Parameters<typeof original.checkKnowledgeStoreMigration>
    ) => {
      const verification = original.checkKnowledgeStoreMigration(...input);
      if (!check.storeBytesFail) return verification;
      return {
        ...verification,
        checks: verification.checks.map((entry) =>
          entry.checkId === "store_bytes" ? { ...entry, result: "failed" as const } : entry,
        ),
      };
    },
  };
});

afterEach(removeKnowledgeStoreMigrationFixtures);

it("commits no cleanup while a check fails, and commits it once the checks pass", async () => {
  const { checkout, context } = await fixture();
  const rule = ruleText.replaceAll(ruleId, extra);
  await write(checkout, extraPath, rule);
  git(checkout, "add", "-A");
  git(checkout, "commit", "--quiet", "-m", "docs: a rule only this checkout has");
  const head = () => git(checkout, "rev-parse", "HEAD").trim();
  const before = head();

  const stopped = await applyKnowledgeStoreMigration(context);
  expect(stopped.verification.checks).toContainEqual({ checkId: "store_bytes", result: "failed" });
  expect(stopped).toMatchObject({ cleanupCommit: null, linkProposals: [] });
  expect(head()).toBe(before);
  expect(await readFile(join(checkout, extraPath), "utf8")).toBe(rule);

  check.storeBytesFail = false;
  const finished = await applyKnowledgeStoreMigration(context);
  expect(finished.cleanupCommit).toBe(head());
  expect(head()).not.toBe(before);
});
