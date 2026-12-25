// pli_b0304b57: a checkout whose own main holds commits its remote lacks, as axli's held 64 owner
// rules while GitHub held 46. The plan reads that main, and the cleanup and the restore are local
// commits; nothing is pushed and no pull request is opened.
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { sha256 } from "@lervo/repository-knowledge";

import {
  declineDocumentProposal,
  inspectDocumentProposals,
} from "../src/knowledge-proposal-lifecycle.js";
import {
  proposeLinkRewrites,
  waitingLinkProposals,
} from "../src/knowledge-store-migration-link-proposals.js";
import {
  readKnowledgeStoreMigrationBackup,
  readKnowledgeStoreMigrationPlan,
} from "../src/knowledge-store-migration-records.js";
import { restoreKnowledgeStoreMigration } from "../src/knowledge-store-migration-restore.js";
import {
  applyKnowledgeStoreMigration,
  knowledgeStoreMigrationStatus,
  planKnowledgeStoreMigration,
} from "../src/knowledge-store-migration.js";
import { readKnowledgeStore } from "../src/knowledge-store.js";
import {
  extra,
  extraPath,
  fixture,
  git,
  normalizationRecord,
  removeKnowledgeStoreMigrationFixtures,
  ruleId,
  rulePath,
  ruleText,
  write,
  type Fixture,
} from "./knowledge-store-migration-fixture.js";

afterEach(removeKnowledgeStoreMigrationFixtures);

const POLICY = ".lervo/knowledge/policy.yaml";
const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );
const head = (root: string) => git(root, "rev-parse", "HEAD").trim();
const remoteBranches = (remote: string) => git(remote, "branch", "--list", "--format=%(refname)");

/** The owner states one more rule on main and never pushes it. */
async function unpushedRule({ checkout }: Fixture): Promise<void> {
  await write(checkout, extraPath, ruleText.replaceAll(ruleId, extra));
  git(checkout, "add", "-A");
  git(checkout, "commit", "--quiet", "-m", "docs: a rule only this checkout has");
}

describe("a knowledge store migration from the checkout's own main (pli_b0304b57)", () => {
  it("reads origin's main as before when the local main holds nothing origin lacks", async () => {
    const { context } = await fixture();
    const { plan } = await planKnowledgeStoreMigration(context, { record: false });
    expect(plan.baseSource).toBeUndefined();
    expect(plan.items.map((item) => item.path)).not.toContain(extraPath);
  });

  it("moves every rule of the local main and cleans up with a local commit, pushing nothing", async () => {
    const setup = await fixture();
    const { checkout, remote, forge, context, storage } = setup;
    await unpushedRule(setup);
    // origin's main moves on too: the local main is ahead and behind, as axli's was.
    git(checkout, "checkout", "--quiet", "-b", "elsewhere", "origin/main");
    await write(checkout, "docs/elsewhere.md", "# Pushed from another clone\n");
    // A rule only the remote holds, as axli's retired ones: reported, not moved.
    const remoteRule = `docs/instructions/generated/rule_${"e".repeat(24)}.md`;
    await write(checkout, remoteRule, ruleText.replaceAll(ruleId, `rule_${"e".repeat(24)}`));
    git(checkout, "add", "-A");
    git(checkout, "commit", "--quiet", "-m", "docs: pushed from another clone");
    git(checkout, "push", "--quiet", "origin", "elsewhere:main");
    git(checkout, "checkout", "--quiet", "main");
    git(checkout, "branch", "--quiet", "-D", "elsewhere");
    expect(git(checkout, "rev-list", "--left-right", "--count", "origin/main...main").trim()).toBe(
      "1\t1",
    );
    const pushedBefore = git(remote, "rev-parse", "main").trim();
    const { plan, remoteOnly } = await planKnowledgeStoreMigration(context, { record: false });
    expect(plan.baseSource).toBe("local");
    expect(remoteOnly).toEqual([remoteRule]);
    expect(plan.items.map((item) => item.path)).not.toContain(remoteRule);
    expect(plan.baseRevision).toBe(head(checkout));
    expect(plan.items.map((item) => item.path)).toEqual(
      expect.arrayContaining([rulePath, extraPath]),
    );
    const policyBefore = await readFile(join(checkout, POLICY), "utf8").catch(() => null);
    const guide = await readFile(join(checkout, "docs/guide.md"), "utf8");

    const applied = await applyKnowledgeStoreMigration(context);
    expect(applied.cleanupPullRequest).toBeNull();
    expect(applied.cleanupCommit).toBe(head(checkout));
    expect(forge.pulls).toEqual([]);
    expect(git(remote, "rev-parse", "main").trim()).toBe(pushedBefore);
    expect(remoteBranches(remote)).not.toContain("knowledge-store-cleanup");
    expect(await exists(join(checkout, rulePath))).toBe(false);
    expect(await exists(join(checkout, extraPath))).toBe(false);
    expect(await readFile(join(checkout, POLICY), "utf8")).toContain("store");
    expect(git(checkout, "log", "-1", "--format=%s%n%b")).toContain(
      `Lervo-Effect-Plan: ${applied.planId}`,
    );
    // The owner's own document keeps its bytes; its rewritten links wait in one proposal.
    expect(await readFile(join(checkout, "docs/guide.md"), "utf8")).toBe(guide);
    expect(applied.linkProposals).toEqual(["docs/guide.md"]);
    const proposals = [...readKnowledgeStore(storage).items.values()].filter(
      (item) => item.kind === "document_proposal",
    );
    expect(proposals).toHaveLength(1);
    expect(git(checkout, "status", "--porcelain", "--", "docs", ".prettierignore")).toBe("");
    // The proposal is judged against this main, which origin's lacks, and waits for the owner.
    const inspected = await inspectDocumentProposals(storage, checkout);
    expect(inspected.baseRef).toBe("refs/heads/main");
    expect(inspected.proposals.map((proposal) => [proposal.path, proposal.pending])).toEqual([
      ["docs/guide.md", true],
    ]);
    expect(await waitingLinkProposals(storage, inspected.proposals)).toEqual({
      planId: applied.planId,
      documents: ["docs/guide.md"],
      since: expect.any(String),
    });
    // Declined, the rewrite is not proposed again while the document keeps these bytes, even by
    // a later plan with the same links, whose write is a new request the store has not applied.
    expect(
      await declineDocumentProposal(storage, {
        proposal: inspected.proposals[0]!,
        sessionDigest: sha256("claude\0owner-session"),
        reasonCode: "out_of_scope",
        now: new Date(),
      }),
    ).toBe("settled");
    const record = readKnowledgeStore(storage).migrations.get(applied.planId)!;
    const migrated = await readKnowledgeStoreMigrationPlan(storage, record);
    expect(await proposeLinkRewrites(context, migrated)).toEqual(["docs/guide.md"]);
    const later = { ...migrated, planId: `${migrated.planId}-later` };
    expect(await proposeLinkRewrites(context, later)).toEqual(["docs/guide.md"]);
    expect(
      [...readKnowledgeStore(storage).items.values()].filter(
        (item) => item.kind === "document_proposal",
      ),
    ).toEqual([]);

    // Applied again, it finds its commit and changes nothing.
    const again = await applyKnowledgeStoreMigration(context);
    expect(again.cleanupCommit).toBe(applied.cleanupCommit);
    expect(head(checkout)).toBe(applied.cleanupCommit);

    const restored = await restoreKnowledgeStoreMigration(context, { planId: applied.planId });
    expect(restored.state).toBe("restored");
    expect(await readFile(join(checkout, rulePath), "utf8")).toBe(ruleText);
    expect(await readFile(join(checkout, extraPath), "utf8")).toBe(
      ruleText.replaceAll(ruleId, extra),
    );
    expect(await readFile(join(checkout, POLICY), "utf8").catch(() => null)).toBe(policyBefore);
    expect(git(checkout, "log", "-1", "--format=%s")).toContain(
      "return Lervo knowledge from the Lervo store",
    );
    expect(forge.pulls).toEqual([]);
    expect(git(remote, "rev-parse", "main").trim()).toBe(pushedBefore);
  });

  it("names only what it put back when a record no commit held never left the folder", async () => {
    const setup = await fixture();
    const { checkout, context } = setup;
    await unpushedRule(setup);
    const record = normalizationRecord();
    await write(checkout, record.path, record.text);
    const { planId, cleanupCommit } = await applyKnowledgeStoreMigration(context);
    expect(cleanupCommit).toBe(head(checkout));
    const restored = await restoreKnowledgeStoreMigration(context, { planId });
    expect(restored).toMatchObject({
      state: "restored",
      restoredFiles: expect.arrayContaining([rulePath, extraPath]),
      keptFiles: [],
    });
    expect((restored as { restoredFiles: string[] }).restoredFiles).not.toContain(record.path);
    expect(await readFile(join(checkout, record.path), "utf8")).toBe(record.text);
  });

  // pli_38f9113d: kimjh96.github.io held no knowledge file, so its plan had nothing to back up.
  it("moves a repository that holds no knowledge file, and takes the move back", async () => {
    const { checkout, context, storage } = await fixture();
    git(checkout, "rm", "-r", "--quiet", "docs/instructions", ".lervo/knowledge");
    git(checkout, "commit", "--quiet", "-m", "docs: keep no knowledge file");
    const { plan } = await planKnowledgeStoreMigration(context, { record: false });
    expect(plan).toMatchObject({ baseSource: "local", items: [] });

    const applied = await applyKnowledgeStoreMigration(context, { planId: plan.planId });
    expect(applied.imported).toBe(true);
    expect(applied.verification.checks.filter((check) => check.result === "failed")).toEqual([]);
    expect(knowledgeStoreMigrationStatus(storage).authority).toBe("store");
    expect(
      await readKnowledgeStoreMigrationBackup({
        projectId: storage.manifest.projectId,
        planId: plan.planId,
      }),
    ).toEqual([]);

    const restored = await restoreKnowledgeStoreMigration(context, { planId: plan.planId });
    expect(restored).toMatchObject({ state: "restored", restoredFiles: [] });
    expect(knowledgeStoreMigrationStatus(storage).authority).toBe("repository");
  });

  it("reads an open publication pull request against its own base, so retired rules stay retired", async () => {
    const setup = await fixture();
    const { checkout, forge, context } = setup;
    const retired = ["d", "e", "f"].map((letter) => `rule_${letter.repeat(24)}`);
    const pathOf = (id: string) => `docs/instructions/generated/${id}.md`;
    // The remote adds three rules after the local main diverged from it, as axli's GitHub did.
    git(checkout, "checkout", "--quiet", "-b", "remote-side", "origin/main");
    for (const id of retired) await write(checkout, pathOf(id), ruleText.replaceAll(ruleId, id));
    git(checkout, "add", "-A");
    git(checkout, "commit", "--quiet", "-m", "docs: three rules the remote adds");
    git(checkout, "push", "--quiet", "origin", "remote-side:main");
    // The publication pull request branches from the remote's main and changes one other file.
    git(checkout, "checkout", "--quiet", "-b", "lervo/knowledge-outputs");
    await write(checkout, ".lervo/knowledge/source-lineage/ab/lineage.json", '{"lineage":2}\n');
    git(checkout, "add", "-A");
    git(checkout, "commit", "--quiet", "-m", "chore: refresh a lineage");
    const head = git(checkout, "rev-parse", "HEAD").trim();
    git(checkout, "push", "--quiet", "origin", "lervo/knowledge-outputs");
    forge.pulls.push({
      number: 2,
      state: "open",
      headRevision: head,
      mergeCommit: null,
      url: "https://example.test/pull/2",
      head: "lervo/knowledge-outputs",
      base: "main",
    });
    // The owner's own main had the three rules too and retired them, and never pushed.
    git(checkout, "checkout", "--quiet", "main");
    git(checkout, "branch", "--quiet", "-D", "remote-side");
    for (const id of retired) await write(checkout, pathOf(id), ruleText.replaceAll(ruleId, id));
    git(checkout, "add", "-A");
    git(checkout, "commit", "--quiet", "-m", "docs: the same three rules");
    git(checkout, "rm", "--quiet", ...retired.map(pathOf));
    git(checkout, "commit", "--quiet", "-m", "docs: retire three rules");
    await unpushedRule(setup);

    const { plan, blockers } = await planKnowledgeStoreMigration(context, { record: false });
    expect(blockers).toEqual([]);
    expect(plan.baseSource).toBe("local");
    const paths = plan.items.map((item) => item.path);
    for (const id of retired) expect(paths).not.toContain(pathOf(id));
    expect(paths).toEqual(expect.arrayContaining([rulePath, extraPath]));
    // The pull request's own change still comes in, from its head.
    expect(
      plan.items.find((item) => item.path === ".lervo/knowledge/source-lineage/ab/lineage.json")
        ?.from,
    ).toMatchObject({ source: "publication_pull_request", pullRequest: 2 });
  });

  it("blocks a pull request that edits a rule the local main retired, rather than revive it", async () => {
    const setup = await fixture();
    const { checkout, forge, context } = setup;
    const kept = `rule_${"d".repeat(24)}`;
    const keptPath = `docs/instructions/generated/${kept}.md`;
    // Both mains hold the rule; the pull request edits it, and the owner retires it locally.
    await write(checkout, keptPath, ruleText.replaceAll(ruleId, kept));
    git(checkout, "add", "-A");
    git(checkout, "commit", "--quiet", "-m", "docs: a rule both mains hold");
    git(checkout, "push", "--quiet", "origin", "main");
    git(checkout, "checkout", "--quiet", "-b", "lervo/knowledge-outputs");
    await write(checkout, keptPath, ruleText.replaceAll(ruleId, kept).replace("two", "three"));
    git(checkout, "commit", "--quiet", "-am", "docs: edit the rule");
    const head = git(checkout, "rev-parse", "HEAD").trim();
    git(checkout, "push", "--quiet", "origin", "lervo/knowledge-outputs");
    forge.pulls.push({
      number: 3,
      state: "open",
      headRevision: head,
      mergeCommit: null,
      url: "https://example.test/pull/3",
      head: "lervo/knowledge-outputs",
      base: "main",
    });
    git(checkout, "checkout", "--quiet", "main");
    git(checkout, "rm", "--quiet", keptPath);
    git(checkout, "commit", "--quiet", "-m", "docs: retire the rule");

    const { plan, blockers } = await planKnowledgeStoreMigration(context, { record: false });
    expect(plan.baseSource).toBe("local");
    expect(blockers).toEqual([
      { code: "knowledge_store_migration_publication_retired_locally", path: keptPath },
    ]);
    expect(plan.items.map((item) => item.path)).not.toContain(keptPath);
  });

  it("commits nothing when a rule came after the plan, so no rule silently stops applying", async () => {
    const setup = await fixture();
    const { checkout, context } = setup;
    await unpushedRule(setup);
    // Held once after the import, as a checkout off its base holds it.
    git(checkout, "checkout", "--quiet", "-b", "feature");
    await expect(applyKnowledgeStoreMigration(context)).rejects.toMatchObject({
      code: "knowledge_store_migration_cleanup_held",
    });
    git(checkout, "checkout", "--quiet", "main");
    // Meanwhile a rule is committed on main; the store never got it.
    const later = `rule_${"d".repeat(24)}`;
    const laterPath = `docs/instructions/generated/${later}.md`;
    await write(checkout, laterPath, ruleText.replaceAll(ruleId, later));
    git(checkout, "add", "-A");
    git(checkout, "commit", "--quiet", "-m", "docs: a rule after the plan");
    const before = head(checkout);
    await expect(applyKnowledgeStoreMigration(context)).rejects.toMatchObject({
      code: "knowledge_store_migration_cleanup_held",
      message: expect.stringContaining(laterPath),
    });
    expect(head(checkout)).toBe(before);
    expect(await exists(join(checkout, rulePath))).toBe(true);
    expect(await exists(join(checkout, laterPath))).toBe(true);
  });

  it("commits nothing when a rule was retired after the plan, so it never applies again", async () => {
    const setup = await fixture();
    const { checkout, context } = setup;
    await unpushedRule(setup);
    git(checkout, "checkout", "--quiet", "-b", "feature");
    await expect(applyKnowledgeStoreMigration(context)).rejects.toMatchObject({
      code: "knowledge_store_migration_cleanup_held",
    });
    git(checkout, "checkout", "--quiet", "main");
    // The owner retires a planned rule meanwhile, which removes its file.
    git(checkout, "rm", "--quiet", extraPath);
    git(checkout, "commit", "--quiet", "-m", "docs: retire a rule after the plan");
    const before = head(checkout);
    await expect(applyKnowledgeStoreMigration(context)).rejects.toMatchObject({
      code: "knowledge_store_migration_cleanup_held",
      message: expect.stringContaining(`${extraPath} (deleted)`),
    });
    expect(head(checkout)).toBe(before);
    expect(await exists(join(checkout, rulePath))).toBe(true);
  });

  it("commits nothing off the base branch, and finishes once the checkout is back on it", async () => {
    const setup = await fixture();
    const { checkout, context } = setup;
    await unpushedRule(setup);
    git(checkout, "checkout", "--quiet", "-b", "feature");
    await expect(applyKnowledgeStoreMigration(context)).rejects.toMatchObject({
      code: "knowledge_store_migration_cleanup_held",
    });
    expect(await exists(join(checkout, rulePath))).toBe(true);
    git(checkout, "checkout", "--quiet", "main");
    const applied = await applyKnowledgeStoreMigration(context);
    expect(applied.cleanupCommit).toBe(head(checkout));
    expect(await exists(join(checkout, rulePath))).toBe(false);
  });
});
