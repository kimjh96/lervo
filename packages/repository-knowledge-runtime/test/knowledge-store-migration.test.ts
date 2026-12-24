import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { knowledgeStoreDirectory } from "@lervo/project-storage";
import {
  KNOWLEDGE_LIFECYCLE_BASELINE_ITEM_ID,
  knowledgeFrozenListEntries,
  knowledgeFrozenListPaths,
  sha256,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error The repository format-ownership check is plain ESM.
import * as formatOwnership from "../../../scripts/quality/lib/format-ownership.mjs";
// @ts-expect-error The repository frozen-list reader is plain ESM.
import * as frozenFormatList from "../../../scripts/quality/lib/frozen-format-list.mjs";

import { lintKnowledgeAuthorityAgreement } from "../src/knowledge-authority-agreement.js";
import { readKnowledgeAliases } from "../src/knowledge-store-migration-aliases.js";
import { knowledgeCleanupBranch } from "../src/knowledge-store-migration-cleanup-pull.js";
import { restoreKnowledgeStoreMigration } from "../src/knowledge-store-migration-restore.js";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
  verifyKnowledgeStoreMigration,
} from "../src/knowledge-store-migration.js";
import { readKnowledgeStore, writeKnowledge } from "../src/knowledge-store.js";
import {
  knowledgeStoreEmptyHost,
  readDeliverableKnowledgeRules,
} from "../src/knowledge-store-reads.js";
import {
  fixture,
  git,
  remoteFile,
  removeKnowledgeStoreMigrationFixtures,
  ruleId,
  rulePath,
  ruleText,
  write,
} from "./knowledge-store-migration-fixture.js";

afterEach(removeKnowledgeStoreMigrationFixtures);

describe("knowledge store migration", () => {
  it("plans every moved root, keeps what stays, and records only a plan without blockers", async () => {
    const { context, storage } = await fixture();
    const planned = await planKnowledgeStoreMigration(context, { record: true });
    expect(planned.blockers).toEqual([]);
    expect(planned.plan.items.map((item) => [item.kind, item.path])).toEqual([
      ["normalization_result", ".lervo/knowledge/document-normalizations/ab/record.yaml"],
      ["lifecycle_baseline", ".lervo/knowledge/history-acceptance.json"],
      ["citation", ".lervo/knowledge/source-lineage/ab/lineage.json"],
      ["owner_rule", rulePath],
    ]);
    expect(planned.plan.items.find((item) => item.kind === "owner_rule")?.title).toBe(
      "Keep replies short",
    );
    expect(planned.plan.inboundLinks).toEqual([
      {
        document: "docs/guide.md",
        target: `instructions/generated/${ruleId}.md`,
        targetPath: rulePath,
        itemId: ruleId,
      },
    ]);
    // History keeps the commit and an HMAC of the author, never the email.
    const history = planned.plan.history.find((entry) => entry.itemId === ruleId)!;
    expect(history.commits).toHaveLength(1);
    expect(history.commits[0]!.authorIdentityHash).toMatch(/^hmac-sha256:[a-f0-9]{64}$/u);
    expect(JSON.stringify(planned.plan)).not.toContain("test@example.com");
    const ledger = readKnowledgeStore(storage);
    expect(ledger.migrations.get(planned.plan.planId)?.phases.map((phase) => phase.phase)).toEqual([
      "planned",
    ]);
    expect(ledger.authorities.get(storage.manifest.projectId)).toBeUndefined();
  });

  it("plans a repository that tracks its project profile, which stays in the repository", async () => {
    const { context, checkout } = await fixture();
    await write(checkout, ".lervo/project-profile.json", "{}\n");
    git(checkout, "add", "-A");
    git(checkout, "commit", "--quiet", "-m", "chore: name the project");
    git(checkout, "push", "--quiet", "origin", "main");
    const planned = await planKnowledgeStoreMigration(context, { record: true });
    expect(planned.blockers).toEqual([]);
    expect(planned.recorded).toBe(true);
    expect(planned.plan.items.map((item) => item.path)).not.toContain(
      ".lervo/project-profile.json",
    );
  });

  it("fails a tracked knowledge root the inventory does not name instead of guessing", async () => {
    const { context, checkout, storage } = await fixture();
    await write(checkout, ".lervo/knowledge/bundles/c.json", "{}\n");
    git(checkout, "add", "-A");
    git(checkout, "commit", "--quiet", "-m", "chore: claim");
    git(checkout, "push", "--quiet", "origin", "main");
    const planned = await planKnowledgeStoreMigration(context, { record: true });
    expect(planned.blockers).toEqual([
      { code: "knowledge_store_migration_root_unlisted", path: ".lervo/knowledge/bundles/" },
    ]);
    expect(planned.recorded).toBe(false);
    expect(readKnowledgeStore(storage).migrations.size).toBe(0);
    await expect(applyKnowledgeStoreMigration(context)).rejects.toMatchObject({
      code: "knowledge_store_migration_blocked",
    });
  });

  it("waits for every rollout condition before any repository moves", async () => {
    const { context, storage } = await fixture();
    await expect(
      applyKnowledgeStoreMigration({ ...context, convergenceProposalsStored: false }),
    ).rejects.toMatchObject({ code: "knowledge_store_convergence_pending" });
    await expect(
      applyKnowledgeStoreMigration({ ...context, restoreReady: false }),
    ).rejects.toMatchObject({ code: "knowledge_store_restore_pending" });
    await expect(
      applyKnowledgeStoreMigration({ ...context, proposalOfferingReady: false }),
    ).rejects.toMatchObject({ code: "knowledge_store_proposal_offering_pending" });
    await expect(
      applyKnowledgeStoreMigration({
        ...context,
        storage: { ...storage, writableEventSchemaVersion: 20 },
      }),
    ).rejects.toMatchObject({ code: "knowledge_store_writer_pending" });
    expect(readKnowledgeStore(storage).authorities.size).toBe(0);
  });

  it("imports items from an open publication pull request and closes it after apply", async () => {
    const { context, checkout, forge, storage } = await fixture();
    const extra = `rule_${"b".repeat(24)}`;
    git(checkout, "checkout", "--quiet", "-b", "lervo/knowledge-outputs");
    await write(
      checkout,
      `docs/instructions/generated/${extra}.md`,
      ruleText.replaceAll(ruleId, extra).replace("Keep replies short", "Name the plan"),
    );
    git(checkout, "rm", "--quiet", ".lervo/knowledge/source-lineage/ab/lineage.json");
    git(checkout, "add", "-A");
    git(checkout, "commit", "--quiet", "-m", "docs: apply an owner rule");
    const head = git(checkout, "rev-parse", "HEAD").trim();
    git(checkout, "push", "--quiet", "origin", "lervo/knowledge-outputs");
    git(checkout, "checkout", "--quiet", "main");
    forge.pulls.push({
      number: 7,
      state: "open",
      headRevision: head,
      mergeCommit: null,
      url: "https://example.test/pull/7",
      head: "lervo/knowledge-outputs",
      base: "main",
    });
    const planned = await planKnowledgeStoreMigration(context, { record: false });
    expect(planned.plan.items.find((item) => item.itemId === extra)?.from).toEqual({
      source: "publication_pull_request",
      pullRequest: 7,
      headRevision: head,
    });
    expect(planned.plan.items.some((item) => item.kind === "citation")).toBe(false);
    const applied = await applyKnowledgeStoreMigration(context, { planId: planned.plan.planId });
    expect(applied.closedPublicationPullRequests).toEqual([7]);
    expect(forge.closed[0]!.comment).toContain(planned.plan.planId);
    expect(readKnowledgeStore(storage).items.has(extra)).toBe(true);
    // Restore gives the publication pull request its items back.
    const restored = await restoreKnowledgeStoreMigration(context, { planId: applied.planId });
    expect(restored).toMatchObject({ state: "restored", reopenedPublicationPullRequests: [7] });
    expect(forge.pulls.find((pull) => pull.number === 7)?.state).toBe("open");
  });

  it("leaves a publication pull request open when its head moved since the plan", async () => {
    const { context, forge } = await fixture();
    const planned = await planKnowledgeStoreMigration(context, { record: false });
    forge.pulls.push({
      number: 8,
      state: "open",
      headRevision: "f".repeat(40),
      mergeCommit: null,
      url: "https://example.test/pull/8",
      head: "lervo/knowledge-outputs",
      base: "main",
    });
    const plan = {
      ...planned.plan,
      publicationPullRequests: [{ number: 8, headRevision: "e".repeat(40) }],
    };
    const { closeImportedPublicationPullRequests } =
      await import("../src/knowledge-store-migration-cleanup-pull.js");
    expect(
      await closeImportedPublicationPullRequests({
        plan,
        forge,
        open: await forge.openPullRequests("lervo/knowledge-outputs"),
      }),
    ).toEqual({ closed: [], leftOpen: [8] });
    expect(forge.pulls.find((pull) => pull.number === 8)?.state).toBe("open");
  });

  it("applies with a byte-exact backup, opens the cleanup, verifies, and is idempotent", async () => {
    const { context, storage, forge, remote } = await fixture();
    const planned = await planKnowledgeStoreMigration(context, { record: true });
    const applied = await applyKnowledgeStoreMigration(context, { planId: planned.plan.planId });
    expect(applied.imported).toBe(true);
    expect(applied.verification.checks.slice(0, 4)).toEqual([
      { checkId: "store_authority", result: "passed" },
      { checkId: "store_bytes", result: "passed" },
      { checkId: "item_count", result: "passed" },
      { checkId: "inbound_links", result: "passed" },
    ]);
    expect(applied.verification.pendingChecks).toHaveLength(6);
    const ledger = readKnowledgeStore(storage);
    expect(ledger.authorities.get(storage.manifest.projectId)).toBe("store");
    expect(ledger.items.get(ruleId)?.contentHash).toBe(sha256(ruleText));
    expect(ledger.items.has(KNOWLEDGE_LIFECYCLE_BASELINE_ITEM_ID)).toBe(true);
    expect(ledger.items.has(`profile_${"a".repeat(24)}`)).toBe(true);
    const imported = storage.events
      .list({ types: ["knowledge.rule.state_changed"] })
      .map((event) => event.payload as { reason: string; by: string; toState: string });
    expect(imported).toEqual([
      expect.objectContaining({ reason: "imported", by: "lervo", toState: "active" }),
    ]);
    // The backup holds every planned file byte for byte.
    const backup = join(
      knowledgeStoreDirectory(storage.manifest.projectId),
      "backups",
      planned.plan.planId,
    );
    expect(await readFile(join(backup, "files", rulePath), "utf8")).toBe(ruleText);
    // The cleanup pull request removes the moved files and writes the store authority.
    const branch = knowledgeCleanupBranch(planned.plan.planId, 0);
    expect(forge.pulls.at(-1)).toMatchObject({ head: branch, base: "main", state: "open" });
    expect(remoteFile(remote, branch, rulePath)).toBeNull();
    expect(remoteFile(remote, branch, ".lervo/knowledge/policy.yaml")).toContain(
      "knowledge:\n  authority: store\n",
    );
    // Schema 2: each listed path with the hash of the bytes the cleanup leaves it.
    expect(knowledgeFrozenListEntries(remoteFile(remote, branch, ".prettierignore")!)).toEqual([
      { path: "docs/reviewed.md", contentHash: sha256("# Reviewed\n") },
    ]);
    expect(remoteFile(remote, branch, "docs/guide.md")).toBe(
      `See the rule (\`lervo:owner_rule/${ruleId}\`, "Keep replies short").\n`,
    );
    expect((await readKnowledgeAliases(storage)).get(rulePath)).toBe(ruleId);
    // Applying again changes nothing in the store and opens no second pull request.
    const version = ledger.version;
    const again = await applyKnowledgeStoreMigration(context, { planId: planned.plan.planId });
    expect(again.imported).toBe(false);
    expect(readKnowledgeStore(storage).version).toBe(version);
    expect(forge.pulls.filter((pull) => pull.head === branch)).toHaveLength(1);
  });

  it("records measured checks without counting an unmeasured one as passed", async () => {
    const { context } = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(context);
    const verified = await verifyKnowledgeStoreMigration(context, {
      planId,
      measured: [{ checkId: "freshness_throughput", result: "failed" }],
    });
    expect(verified.checks).toContainEqual({ checkId: "freshness_throughput", result: "failed" });
    expect(verified.pendingChecks).not.toContain("freshness_throughput");
    expect(verified.pendingChecks).toContain("regression_list");
  });

  it("sets store authority on every reapply after a restore, each cycle with its own cleanup", async () => {
    const { context, storage, forge } = await fixture();
    const projectId = storage.manifest.projectId;
    const planIds: string[] = [];
    for (let cycle = 0; cycle < 3; cycle += 1) {
      const applied = await applyKnowledgeStoreMigration(context);
      planIds.push(applied.planId);
      expect(readKnowledgeStore(storage).authorities.get(projectId)).toBe("store");
      expect(
        applied.verification.checks.slice(0, 4).every((check) => check.result === "passed"),
      ).toBe(true);
      expect(applied.cleanupPullRequest).toMatchObject({
        state: "open",
        head: knowledgeCleanupBranch(applied.planId, cycle),
      });
      if (cycle < 2) {
        expect(
          (await restoreKnowledgeStoreMigration(context, { planId: applied.planId })).state,
        ).toBe("restored");
        expect(readKnowledgeStore(storage).authorities.get(projectId)).toBe("repository");
      }
    }
    // Nothing changed in the base tree, so every cycle applied the same plan.
    expect(new Set(planIds).size).toBe(1);
    expect(forge.pulls.filter((pull) => pull.state === "open")).toHaveLength(1);
  });

  it("verifies against the store the apply left, so a rule edited since passes", async () => {
    const { context, storage } = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(context);
    const edited = new TextEncoder().encode(ruleText.replace("two sentences", "one sentence"));
    await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${"e".repeat(24)}`,
        origin: "owner",
        baseVersion: readKnowledgeStore(storage).version,
        afterRequestIds: [],
        changes: [{ itemId: ruleId, kind: "owner_rule", contentHash: sha256(edited) }],
      },
      contents: new Map([[sha256(edited), edited]]),
      writer: "local",
    });
    const verified = await verifyKnowledgeStoreMigration(context, { planId });
    expect(verified.checks.slice(0, 4).map((check) => check.result)).toEqual([
      "passed",
      "passed",
      "passed",
      "passed",
    ]);
  });

  it("resumes an apply under the same plan after the store moved on", async () => {
    const { context, storage } = await fixture();
    const planned = await planKnowledgeStoreMigration(context, { record: true });
    const other = new TextEncoder().encode("catalog\n");
    await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${"f".repeat(24)}`,
        origin: "lervo",
        baseVersion: readKnowledgeStore(storage).version,
        afterRequestIds: [],
        changes: [
          {
            itemId: `catalog_${"f".repeat(24)}`,
            kind: "catalog_entry",
            contentHash: sha256(other),
          },
        ],
      },
      contents: new Map([[sha256(other), other]]),
      writer: "local",
    });
    const applied = await applyKnowledgeStoreMigration(context, { planId: planned.plan.planId });
    expect(applied.planId).toBe(planned.plan.planId);
  });

  it("compares no authority on a host that never opened the project's store, such as CI", async () => {
    const { checkout, storage } = await fixture("prj_store_migration_ci");
    expect(
      await lstat(knowledgeStoreDirectory(storage.manifest.projectId)).catch(() => null),
    ).toBeNull();
    expect(await lintKnowledgeAuthorityAgreement(checkout)).toEqual([]);
  });
  it("tells a fresh host it has none of a moved repository's knowledge until it imports", async () => {
    const { context, checkout, storage } = await fixture();
    expect(await knowledgeStoreEmptyHost(storage, checkout)).toBe(false);
    // The merged cleanup set the policy; this host's store never recorded the migration.
    const policy = join(checkout, ".lervo/knowledge/policy.yaml");
    await writeFile(policy, `${await readFile(policy, "utf8")}knowledge:\n  authority: store\n`);
    expect(await knowledgeStoreEmptyHost(storage, checkout)).toBe(true);
    expect((await readDeliverableKnowledgeRules(storage, checkout)).emptyHost).toBe(true);
    await applyKnowledgeStoreMigration(context);
    expect(await knowledgeStoreEmptyHost(storage, checkout)).toBe(false);
  });
  it("opens a cleanup pull request whose own frozen-list check passes", async () => {
    const { context, checkout } = await fixture();
    // A listed document, a normalization output, that links to a moved rule.
    await write(
      checkout,
      "docs/reviewed.md",
      `# Reviewed\n\nSee [the rule](instructions/generated/${ruleId}.md).\n`,
    );
    git(checkout, "add", "-A");
    git(checkout, "commit", "--quiet", "-m", "docs: link the rule");
    git(checkout, "push", "--quiet", "origin", "main");
    const { planId } = await applyKnowledgeStoreMigration(context);
    const branch = knowledgeCleanupBranch(planId, 0);
    git(checkout, "fetch", "--quiet", "origin", branch);
    const changed = git(checkout, "diff", "--name-only", "main", `origin/${branch}`)
      .split("\n")
      .filter(Boolean);
    const base = git(checkout, "show", "main:.prettierignore");
    git(checkout, "checkout", "--quiet", `origin/${branch}`);
    // The cleanup rewrote the document's link and keeps it listed.
    expect(changed).toContain("docs/reviewed.md");
    expect(
      knowledgeFrozenListPaths(await readFile(join(checkout, ".prettierignore"), "utf8")),
    ).toContain("docs/reviewed.md");
    expect(
      await formatOwnership.frozenFormatListProblems(
        checkout,
        async () => changed,
        async () => frozenFormatList.frozenFormatPathsIn(base),
      ),
    ).toEqual([]);
  });
});
