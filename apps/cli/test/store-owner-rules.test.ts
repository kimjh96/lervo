// pli_adb0cda4: in a repository whose knowledge moved to the Lervo store, the reports and hints
// that counted the rule folder count the store's rules, and none names the removed folder.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { prepareAppliedInstructionContext } from "@lervo/repository-context";
import { withPolicyKnowledgeAuthority } from "@lervo/repository-knowledge";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  instructionCaptureAttentionItems,
  instructionCaptureCompactLines,
} from "../src/instruction-capture-attention.js";
import { readInstructionCaptureAttention } from "../src/instruction-capture-attention-read.js";
import { storeAppliedRules, storeOwnerRules } from "../src/store-owner-rules.js";
import { FakeForge, git, ruleId, rulePath, storeRepository } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-store-rules-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A checkout whose rule moved to the store and whose cleanup merged: the folder holds none. */
async function moved(): Promise<string> {
  const root = await storeRepository(roots);
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const context = {
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge: new FakeForge(),
      restoreReady: true,
      proposalOfferingReady: true,
    };
    const { plan } = await planKnowledgeStoreMigration(context, { record: true });
    await applyKnowledgeStoreMigration(context, { planId: plan.planId });
  } finally {
    await storage.close();
  }
  const policy = join(root, ".lervo/knowledge/policy.yaml");
  await writeFile(policy, withPolicyKnowledgeAuthority(await readFile(policy, "utf8"), "store"));
  git(root, "rm", "--quiet", rulePath);
  git(root, "commit", "--quiet", "-am", "chore: move Lervo knowledge to the Lervo store");
  return root;
}

describe("owner rules a moved repository's reports count (pli_adb0cda4)", () => {
  it("counts the store's rule in the applied-instruction report, never complete with none", async () => {
    const root = await moved();
    expect(await storeOwnerRules(root)()).toEqual([{ ruleId, bytes: expect.any(Uint8Array) }]);
    const { report, context } = await prepareAppliedInstructionContext({
      repositoryRoot: root,
      expectedPaths: null,
      maximumBytes: 16000,
      storeRules: storeOwnerRules(root),
    });
    expect(report).toMatchObject({ status: "complete", observedCount: 1, preparedCount: 1 });
    expect(context).toContain("Reply in two sentences.");
    expect(context).not.toContain("docs/instructions/generated");
  });

  it("lists the store's rule in the owner-rule line, naming its reader, not the folder", async () => {
    const root = await moved();
    expect(await storeAppliedRules(root)).toMatchObject({
      rules: [{ ruleId, title: "Keep replies short" }],
      totalCount: 1,
    });
    const lines = instructionCaptureCompactLines(await readInstructionCaptureAttention(root));
    const applied = lines.find((line) => line.startsWith("Applied owner rules"));
    expect(applied).toContain("Keep replies short");
    expect(applied).toContain("lervo knowledge rules show");
    expect(applied).not.toContain("docs/instructions/generated");
  });

  it("says the store could not be read instead of listing no rule", () => {
    const lines = instructionCaptureCompactLines({
      candidates: [],
      held: [],
      applied: { rules: [], totalCount: 0, inStore: true, unreadable: true },
    } as unknown as Parameters<typeof instructionCaptureCompactLines>[0]);
    expect(lines).toEqual([
      "Applied owner rules: the Lervo store could not be read, so none is listed here. Delivery reads the same store; `lervo knowledge rules` tries again.",
    ]);
  });

  it("names a store that is not there as unread, with why (pli_2d620337)", async () => {
    const root = await moved();
    const elsewhere = await mkdtemp(resolve(tmpdir(), "lervo-store-rules-empty-"));
    roots.push(elsewhere);
    process.env.LERVO_USER_STATE_DIRECTORY = elsewhere;
    const items = instructionCaptureAttentionItems(await readInstructionCaptureAttention(root));
    expect(
      items.filter(({ kind }) => kind === "instruction_capture_source_unreadable"),
    ).toMatchObject([
      {
        code: "owner_rule_store_unreadable",
        path: null,
        cause: "store_empty",
        unreadRecords: null,
      },
    ]);
  });

  it("follows the store's record in a checkout whose policy and rule folder predate the move", async () => {
    const root = await moved();
    // As the owner's checkout far behind main: no store authority in the policy, old rule files.
    const policy = join(root, ".lervo/knowledge/policy.yaml");
    await writeFile(
      policy,
      withPolicyKnowledgeAuthority(await readFile(policy, "utf8"), "repository"),
    );
    const old = `rule_${"9".repeat(24)}`;
    await mkdir(join(root, "docs/instructions/generated"), { recursive: true });
    await writeFile(
      join(root, `docs/instructions/generated/${old}.md`),
      "# An old rule\n\nOnly the folder holds it.\n",
    );
    expect((await storeOwnerRules(root)())?.map((rule) => rule.ruleId)).toEqual([ruleId]);
    expect((await storeAppliedRules(root))?.rules.map((rule) => rule.title)).toEqual([
      "Keep replies short",
    ]);
  });

  it("reads the rule folder while the repository keeps its rules", async () => {
    const root = await storeRepository(roots);
    expect(await storeOwnerRules(root)()).toBeNull();
    expect(await storeAppliedRules(root)).toBeNull();
  });
});
