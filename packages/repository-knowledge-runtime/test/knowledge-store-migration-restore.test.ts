import { lstat, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { knowledgeStoreDirectory } from "@lervo/project-storage";
import {
  knowledgeRuleProfile,
  knowledgeSkillItemId,
  policyTextKnowledgeAuthority,
  sha256,
  withPolicyKnowledgeAuthority,
  type KnowledgeStoreMigrationPlan,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { changeKnowledgeRule } from "../src/knowledge-rule-changes.js";
import { moveKnowledgeToHostStore } from "../src/knowledge-store-host-move.js";
import { knowledgeCleanupBranch } from "../src/knowledge-store-migration-cleanup-pull.js";
import { knowledgeChangedSinceApply } from "../src/knowledge-store-migration-restore-carry.js";
import { restoreKnowledgeStoreMigration } from "../src/knowledge-store-migration-restore.js";
import { applyKnowledgeStoreMigration } from "../src/knowledge-store-migration.js";
import { readKnowledgeStore, writeKnowledge } from "../src/knowledge-store.js";
import {
  extraPath,
  fixture,
  git,
  lineageRecord,
  mergePull,
  normalizationRecord,
  publicationPullRequest,
  remoteFile,
  removeKnowledgeStoreMigrationFixtures,
  ruleId,
  rulePath,
  ruleText,
  stated,
  statedPath,
  statedText,
  storeWrite,
  write,
  type Fixture,
} from "./knowledge-store-migration-fixture.js";

afterEach(removeKnowledgeStoreMigrationFixtures);

/** Merges the plan's cleanup pull request into the remote base branch. */
function mergeCleanup(setup: Fixture, planId: string): void {
  mergePull(setup, knowledgeCleanupBranch(planId, 0));
}

function lifecycleOf(text: string | null) {
  const profile = knowledgeRuleProfile(ruleId, text ?? "", "");
  return profile === null
    ? null
    : { state: profile.state, weight: profile.weight, dormantBecause: profile.dormantBecause };
}

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

// Each test builds branches in a bare remote; under a full parallel run that takes longer than 5 s.
describe("knowledge store restore", { timeout: 20_000 }, () => {
  it("restores before the cleanup merges: closes it and keeps a checkout file it would overwrite", async () => {
    const { context, storage, forge, checkout } = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(context);
    const lineage = ".lervo/knowledge/source-lineage/ab/lineage.json";
    await rm(join(checkout, rulePath));
    await writeFile(join(checkout, lineage), '{"lineage":"work in progress"}\n');
    const restored = await restoreKnowledgeStoreMigration(context, { planId });
    expect(restored).toMatchObject({
      state: "restored",
      restoredFiles: [rulePath],
      keptFiles: [lineage],
    });
    expect(await readFile(join(checkout, rulePath), "utf8")).toBe(ruleText);
    expect(await readFile(join(checkout, lineage), "utf8")).toBe(
      '{"lineage":"work in progress"}\n',
    );
    expect(forge.pulls.find((pull) => pull.head === knowledgeCleanupBranch(planId, 0))?.state).toBe(
      "closed",
    );
    const ledger = readKnowledgeStore(storage);
    expect(ledger.authorities.get(storage.manifest.projectId)).toBe("repository");
    // History is kept: the imported versions are still there.
    expect(ledger.version).toBeGreaterThan(0);
    expect(await restoreKnowledgeStoreMigration(context, { planId })).toMatchObject({
      state: "restored",
    });
  });

  it("puts back a moved record no commit held, and keeps one changed since", async () => {
    const setup = await fixture();
    const { context, checkout } = setup;
    const missing = normalizationRecord();
    const edited = lineageRecord(setup, "docs/old.md", "docs/guide.md");
    for (const { path, text } of [missing, edited]) await write(checkout, path, text);
    const { planId } = await moveKnowledgeToHostStore(context);
    await rm(join(checkout, missing.path));
    await writeFile(join(checkout, edited.path), "changed: later\n");
    expect(await restoreKnowledgeStoreMigration(context, { planId })).toMatchObject({
      state: "restored",
      restoredFiles: [missing.path],
      keptFiles: [edited.path],
    });
    expect(await readFile(join(checkout, missing.path), "utf8")).toBe(missing.text);
    expect(await readFile(join(checkout, edited.path), "utf8")).toBe("changed: later\n");
  });

  it("puts a record no commit held back in the folder after the cleanup merged", async () => {
    const setup = await fixture();
    const { context, checkout, remote } = setup;
    const record = normalizationRecord();
    await write(checkout, record.path, record.text);
    const { planId } = await applyKnowledgeStoreMigration(context);
    mergeCleanup(setup, planId);
    await rm(join(checkout, record.path));
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe(
      "restore_opened",
    );
    const branch = `lervo/knowledge-store-restore-${planId}`;
    // The pull request returns only what a commit held.
    expect(remoteFile(remote, branch, record.path)).toBeNull();
    mergePull(setup, branch);
    expect(await restoreKnowledgeStoreMigration(context, { planId })).toMatchObject({
      state: "restored",
      restoredFiles: [record.path],
    });
    expect(await readFile(join(checkout, record.path), "utf8")).toBe(record.text);
  });

  it("restores after the cleanup merged only once the revert reaches the base", async () => {
    const setup = await fixture();
    const { context, storage, forge, checkout, remote } = setup;
    const { planId } = await applyKnowledgeStoreMigration(context);
    const branch = knowledgeCleanupBranch(planId, 0);
    git(checkout, "fetch", "--quiet", "origin", branch);
    git(checkout, "merge", "--quiet", "--no-ff", "-m", "Merge cleanup", `origin/${branch}`);
    const merge = git(checkout, "rev-parse", "HEAD").trim();
    git(checkout, "push", "--quiet", "origin", "main");
    Object.assign(
      forge.pulls.find((pull) => pull.head === branch)!,
      {
        state: "merged",
        mergeCommit: merge,
      },
    );
    const opened = await restoreKnowledgeStoreMigration(context, { planId });
    expect(opened.state).toBe("restore_opened");
    const revertBranch = `lervo/knowledge-store-restore-${planId}`;
    expect(remoteFile(remote, revertBranch, rulePath)).toBe(ruleText);
    expect(remoteFile(remote, revertBranch, ".lervo/knowledge/policy.yaml")).not.toContain(
      "authority: store",
    );
    expect(readKnowledgeStore(storage).authorities.get(storage.manifest.projectId)).toBe("store");
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe(
      "restore_pending",
    );
    mergePull(setup, revertBranch);
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe("restored");
    expect(readKnowledgeStore(storage).authorities.get(storage.manifest.projectId)).toBe(
      "repository",
    );
  });

  it("writes back a rule stated in the store since apply through the restore pull request", async () => {
    const setup = await fixture();
    const { context, storage, forge, remote } = setup;
    const { planId } = await applyKnowledgeStoreMigration(context);
    const text = statedText(0);
    await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${"d".repeat(24)}`,
        origin: "owner",
        baseVersion: readKnowledgeStore(storage).version,
        afterRequestIds: [],
        changes: [{ itemId: stated, kind: "owner_rule", contentHash: sha256(text) }],
      },
      contents: new Map([[sha256(text), text]]),
      writer: "local",
    });
    const opened = await restoreKnowledgeStoreMigration(context, { planId });
    expect(opened).toMatchObject({ state: "restore_opened", carriedRuleIds: [stated] });
    const branch = `lervo/knowledge-store-restore-${planId}`;
    expect(remoteFile(remote, branch, `docs/instructions/generated/${stated}.md`)).toBe(
      new TextDecoder().decode(text),
    );
    expect(forge.pulls.find((pull) => pull.head === knowledgeCleanupBranch(planId, 0))?.state).toBe(
      "closed",
    );
    // Readers keep the store, which holds the rule, until the pull request merges.
    expect(readKnowledgeStore(storage).authorities.get(storage.manifest.projectId)).toBe("store");
    mergePull(setup, branch);
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe("restored");
  });

  it("takes the store out of a base policy no cleanup wrote, with the rules it carries", async () => {
    const setup = await fixture();
    const { context, storage, forge, checkout, remote } = setup;
    const policy = ".lervo/knowledge/policy.yaml";
    const before = await readFile(join(checkout, policy), "utf8");
    const { planId } = await moveKnowledgeToHostStore(context);
    await write(checkout, policy, withPolicyKnowledgeAuthority(before, "store"));
    git(checkout, "commit", "--quiet", "-am", "chore: start in the store");
    git(checkout, "push", "--quiet", "origin", "main");
    await storeWrite(storage, "owner", [
      { itemId: stated, kind: "owner_rule", bytes: statedText(0) },
    ]);
    const branch = `lervo/knowledge-store-restore-${planId}`;
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe(
      "restore_opened",
    );
    expect(remoteFile(remote, branch, statedPath)).toBe(new TextDecoder().decode(statedText(0)));
    expect(policyTextKnowledgeAuthority(remoteFile(remote, branch, policy)!)).toBe("repository");
    expect(forge.bodies.at(-1)).toContain(policy);
    mergePull(setup, branch);
    expect(await restoreKnowledgeStoreMigration(context, { planId })).toMatchObject({
      state: "restored",
      returnedPolicy: false,
    });
    expect(git(checkout, "status", "--porcelain")).toBe("");
  });

  it("changes only the authority in the checkout's policy when no pull request carries it", async () => {
    const { context, forge, checkout } = await fixture();
    const policy = join(checkout, ".lervo/knowledge/policy.yaml");
    const before = await readFile(policy, "utf8");
    const { planId } = await moveKnowledgeToHostStore(context);
    await writeFile(policy, withPolicyKnowledgeAuthority(before, "store"));
    git(checkout, "commit", "--quiet", "-am", "chore: start in the store");
    git(checkout, "push", "--quiet", "origin", "main");
    expect(await restoreKnowledgeStoreMigration(context, { planId })).toMatchObject({
      state: "restored",
      returnedPolicy: true,
    });
    expect(await readFile(policy, "utf8")).toBe(withPolicyKnowledgeAuthority(before, "repository"));
    expect(forge.pulls).toEqual([]);
  });

  it("keeps the comments of the checkout's policy", async () => {
    const { context, checkout } = await fixture();
    const policy = join(checkout, ".lervo/knowledge/policy.yaml");
    const commented = `${await readFile(policy, "utf8")}knowledge: # where our rules live\n  authority: store\n`;
    const { planId } = await moveKnowledgeToHostStore(context);
    await writeFile(policy, commented);
    git(checkout, "commit", "--quiet", "-am", "chore: start in the store");
    git(checkout, "push", "--quiet", "origin", "main");
    expect(await restoreKnowledgeStoreMigration(context, { planId })).toMatchObject({
      state: "restored",
      returnedPolicy: true,
    });
    expect(await readFile(policy, "utf8")).toBe(
      commented.replace("authority: store", "authority: repository"),
    );
  });

  it("names a checkout's policy that does not read, and finishes once it does", async () => {
    const { context, storage, checkout } = await fixture();
    const policy = join(checkout, ".lervo/knowledge/policy.yaml");
    const before = await readFile(policy, "utf8");
    const { planId } = await moveKnowledgeToHostStore(context);
    const broken = `${before}knowledge:\n  authority: store\nknowledge: [\n`;
    await writeFile(policy, broken);
    await expect(restoreKnowledgeStoreMigration(context, { planId })).rejects.toMatchObject({
      code: "knowledge_source_unsafe",
      message: expect.stringContaining(".lervo/knowledge/policy.yaml is not valid YAML") as string,
    });
    expect(await readFile(policy, "utf8")).toBe(broken);
    expect(readKnowledgeStore(storage).authorities.get(storage.manifest.projectId)).toBe("store");
    await writeFile(policy, before);
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe("restored");
  });

  it("follows up a merged restore whose base names the store since it was opened", async () => {
    const setup = await fixture();
    const { context, storage, checkout, remote } = setup;
    const policy = ".lervo/knowledge/policy.yaml";
    const before = await readFile(join(checkout, policy), "utf8");
    const { planId } = await moveKnowledgeToHostStore(context);
    await storeWrite(storage, "owner", [
      { itemId: stated, kind: "owner_rule", bytes: statedText(0) },
    ]);
    const branch = `lervo/knowledge-store-restore-${planId}`;
    await restoreKnowledgeStoreMigration(context, { planId });
    await write(checkout, policy, withPolicyKnowledgeAuthority(before, "store"));
    git(checkout, "commit", "--quiet", "-am", "chore: start in the store");
    git(checkout, "push", "--quiet", "origin", "main");
    mergePull(setup, branch);
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe(
      "restore_opened",
    );
    expect(policyTextKnowledgeAuthority(remoteFile(remote, `${branch}-carry`, policy)!)).toBe(
      "repository",
    );
    expect(readKnowledgeStore(storage).authorities.get(storage.manifest.projectId)).toBe("store");
  });

  it("puts a rule stated while the restore pull request is open on its branch", async () => {
    const { context, storage, forge, remote } = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(context);
    await storeWrite(storage, "owner", [
      { itemId: stated, kind: "owner_rule", bytes: statedText(1) },
    ]);
    const opened = await restoreKnowledgeStoreMigration(context, { planId });
    expect(opened.state).toBe("restore_opened");
    const later = `rule_${"e".repeat(24)}`;
    await storeWrite(storage, "owner", [
      { itemId: later, kind: "owner_rule", bytes: statedText(2, later) },
    ]);
    const pending = await restoreKnowledgeStoreMigration(context, { planId });
    expect(pending).toMatchObject({
      state: "restore_pending",
      carriedRuleIds: [stated, later],
    });
    if (pending.state === "restored" || opened.state === "restored") throw new Error("unreachable");
    expect(pending.pullRequest.number).toBe(opened.pullRequest.number);
    const branch = `lervo/knowledge-store-restore-${planId}`;
    expect(remoteFile(remote, branch, `docs/instructions/generated/${later}.md`)).toBe(
      new TextDecoder().decode(statedText(2, later)),
    );
    expect(remoteFile(remote, branch, `docs/instructions/generated/${stated}.md`)).not.toBeNull();
    expect(forge.pulls.filter((pull) => pull.head === branch)).toHaveLength(1);
  });

  it("follows up a merged restore with what the store changed after it was built", async () => {
    const setup = await fixture();
    const { context, storage, forge, remote } = setup;
    const { planId } = await applyKnowledgeStoreMigration(context);
    await storeWrite(storage, "owner", [
      { itemId: stated, kind: "owner_rule", bytes: statedText(1) },
    ]);
    await restoreKnowledgeStoreMigration(context, { planId });
    const branch = `lervo/knowledge-store-restore-${planId}`;
    mergePull(setup, branch);
    // Stated after the branch was pushed: the merged restore does not hold it.
    await storeWrite(storage, "owner", [
      { itemId: stated, kind: "owner_rule", bytes: statedText(3) },
    ]);
    const followUp = await restoreKnowledgeStoreMigration(context, { planId });
    expect(followUp).toMatchObject({ state: "restore_opened" });
    const carryBranch = `${branch}-carry`;
    expect(forge.pulls.at(-1)!.head).toBe(carryBranch);
    expect(remoteFile(remote, carryBranch, `docs/instructions/generated/${stated}.md`)).toBe(
      new TextDecoder().decode(statedText(3)),
    );
    // Readers keep the store until the base holds the rule.
    expect(readKnowledgeStore(storage).authorities.get(storage.manifest.projectId)).toBe("store");
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe(
      "restore_pending",
    );
    mergePull(setup, carryBranch);
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe("restored");
    expect(readKnowledgeStore(storage).authorities.get(storage.manifest.projectId)).toBe(
      "repository",
    );
  });

  it("takes a rule the store removed again off the open restore branch", async () => {
    const setup = await fixture();
    const { context, storage, remote, checkout } = setup;
    const { planId } = await applyKnowledgeStoreMigration(context);
    await storeWrite(storage, "owner", [
      { itemId: stated, kind: "owner_rule", bytes: statedText(1) },
    ]);
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe(
      "restore_opened",
    );
    await storeWrite(storage, "owner", [{ itemId: stated, kind: "owner_rule", bytes: null }]);
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe(
      "restore_pending",
    );
    const branch = `lervo/knowledge-store-restore-${planId}`;
    expect(remoteFile(remote, branch, statedPath)).toBeNull();
    mergePull(setup, branch);
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe("restored");
    expect(remoteFile(remote, "main", statedPath)).toBeNull();
    expect(await exists(join(checkout, statedPath))).toBe(false);
  });

  it("follows up a rule the store removed after the restore merged by removing it", async () => {
    const setup = await fixture();
    const { context, storage, remote } = setup;
    const { planId } = await applyKnowledgeStoreMigration(context);
    await storeWrite(storage, "owner", [
      { itemId: stated, kind: "owner_rule", bytes: statedText(1) },
    ]);
    await restoreKnowledgeStoreMigration(context, { planId });
    const branch = `lervo/knowledge-store-restore-${planId}`;
    mergePull(setup, branch);
    await storeWrite(storage, "owner", [{ itemId: stated, kind: "owner_rule", bytes: null }]);
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe(
      "restore_opened",
    );
    expect(remoteFile(remote, `${branch}-carry`, statedPath)).toBeNull();
    mergePull(setup, `${branch}-carry`);
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe("restored");
    expect(remoteFile(remote, "main", statedPath)).toBeNull();
  });

  it("puts a rule's lifecycle changed back while the restore is open back on its branch", async () => {
    const setup = await fixture();
    const { context, storage, remote } = setup;
    const { planId } = await applyKnowledgeStoreMigration(context);
    const change = (toState: "retired" | "active", reason: "owner_said" | "restored") =>
      changeKnowledgeRule(storage, {
        ruleId,
        request: { kind: "state", toState, reason, by: "owner", evidenceRefs: [] },
      });
    await change("retired", "owner_said");
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe(
      "restore_opened",
    );
    const branch = `lervo/knowledge-store-restore-${planId}`;
    expect(lifecycleOf(remoteFile(remote, branch, rulePath))?.state).toBe("retired");
    await change("active", "restored");
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe(
      "restore_pending",
    );
    expect(remoteFile(remote, branch, rulePath)).toBe(ruleText);
    mergePull(setup, branch);
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe("restored");
    expect(remoteFile(remote, "main", rulePath)).toBe(ruleText);
  });

  it("adds to an open restore branch without dropping a commit someone else pushed", async () => {
    const { context, storage, remote, checkout } = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(context);
    await storeWrite(storage, "owner", [
      { itemId: stated, kind: "owner_rule", bytes: statedText(1) },
    ]);
    await restoreKnowledgeStoreMigration(context, { planId });
    const branch = `lervo/knowledge-store-restore-${planId}`;
    git(checkout, "fetch", "--quiet", "origin", branch);
    git(checkout, "checkout", "--quiet", "-b", "resolve", `origin/${branch}`);
    await write(checkout, "docs/resolution.md", "# Resolved by hand\n");
    git(checkout, "add", "-A");
    git(checkout, "commit", "--quiet", "-m", "docs: resolve a conflict");
    git(checkout, "push", "--quiet", "origin", `resolve:${branch}`);
    git(checkout, "checkout", "--quiet", "main");
    await storeWrite(storage, "owner", [
      { itemId: stated, kind: "owner_rule", bytes: statedText(2) },
    ]);
    expect((await restoreKnowledgeStoreMigration(context, { planId })).state).toBe(
      "restore_pending",
    );
    expect(remoteFile(remote, branch, "docs/resolution.md")).toBe("# Resolved by hand\n");
    expect(remoteFile(remote, branch, statedPath)).toBe(new TextDecoder().decode(statedText(2)));
  });

  it("stops at a follow-up someone closed and opens no other", async () => {
    const setup = await fixture();
    const { context, storage, forge } = setup;
    const { planId } = await applyKnowledgeStoreMigration(context);
    await storeWrite(storage, "owner", [
      { itemId: stated, kind: "owner_rule", bytes: statedText(1) },
    ]);
    await restoreKnowledgeStoreMigration(context, { planId });
    const branch = `lervo/knowledge-store-restore-${planId}`;
    mergePull(setup, branch);
    await storeWrite(storage, "owner", [
      { itemId: stated, kind: "owner_rule", bytes: statedText(2) },
    ]);
    await restoreKnowledgeStoreMigration(context, { planId });
    const followUp = forge.pulls.at(-1)!;
    expect(followUp.head).toBe(`${branch}-carry`);
    followUp.state = "closed";
    const pulls = forge.pulls.length;
    expect(await restoreKnowledgeStoreMigration(context, { planId })).toMatchObject({
      state: "restore_declined",
      pullRequest: { number: followUp.number },
    });
    expect(forge.pulls).toHaveLength(pulls);
    expect(readKnowledgeStore(storage).authorities.get(storage.manifest.projectId)).toBe("store");
  });

  it("leaves a removed publication skill's base link to the pull request that brings it back", async () => {
    const { storage } = await fixture();
    const skillId = knowledgeSkillItemId("tidy-imports");
    const skill = new TextEncoder().encode(
      "---\nname: tidy-imports\ndescription: Sort imports.\n---\n\n# Tidy imports\n",
    );
    await storeWrite(storage, "lervo", [{ itemId: skillId, kind: "learned_skill", bytes: skill }]);
    const appliedVersion = readKnowledgeStore(storage).version;
    await storeWrite(storage, "lervo", [{ itemId: skillId, kind: "learned_skill", bytes: null }]);
    const plan = {
      planId: "kmp_test",
      items: [
        {
          itemId: skillId,
          kind: "learned_skill",
          path: ".agents/skills/tidy-imports/SKILL.md",
          contentHash: sha256(skill),
          byteCount: skill.byteLength,
          title: "tidy-imports",
          from: {
            source: "publication_pull_request",
            pullRequest: 7,
            headRevision: "a".repeat(40),
          },
          companions: [".claude/skills/tidy-imports"],
        },
      ],
    } as unknown as KnowledgeStoreMigrationPlan;
    const carry = await knowledgeChangedSinceApply(
      storage,
      readKnowledgeStore(storage),
      plan,
      appliedVersion,
    );
    expect([...carry.expected.keys()]).toEqual([]);
    expect(carry.remove).toEqual([]);
    expect(carry.notCarried).toEqual([
      { itemId: skillId, kind: "learned_skill", reason: "in_publication_pull_request" },
    ]);
  });

  it("restores from the store's own bytes on a host without the backup", async () => {
    const { context, storage, checkout } = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(context);
    await rm(join(knowledgeStoreDirectory(storage.manifest.projectId), "backups", planId), {
      recursive: true,
    });
    await rm(join(checkout, rulePath));
    const restored = await restoreKnowledgeStoreMigration(context, { planId });
    expect(restored).toMatchObject({ state: "restored", restoredFiles: [rulePath] });
    expect(await readFile(join(checkout, rulePath), "utf8")).toBe(ruleText);
  });

  it("writes no file a publication pull request alone held into the checkout; that pull request carries it", async () => {
    const setup = await fixture();
    await publicationPullRequest(setup);
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    await rm(join(setup.checkout, rulePath));
    const restored = await restoreKnowledgeStoreMigration(setup.context, { planId });
    expect(restored).toMatchObject({
      state: "restored",
      restoredFiles: [rulePath],
      reopenedPublicationPullRequests: [7],
      notReopenedPublicationFiles: [],
    });
    expect(await exists(join(setup.checkout, extraPath))).toBe(false);
  });

  it("names the files of a publication pull request it could not reopen", async () => {
    const setup = await fixture();
    await publicationPullRequest(setup);
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    // Someone pushed to the closed pull request's branch, so GitHub will not reopen it as imported.
    setup.forge.pulls.find((pull) => pull.number === 7)!.headRevision = "f".repeat(40);
    const restored = await restoreKnowledgeStoreMigration(setup.context, { planId });
    expect(restored).toMatchObject({
      state: "restored",
      notReopenedPublicationPullRequests: [7],
      notReopenedPublicationFiles: [extraPath],
    });
    expect(await exists(join(setup.checkout, extraPath))).toBe(false);
  });

  it("reverts a merged cleanup without adding a publication pull request's files to the base", async () => {
    const setup = await fixture();
    await publicationPullRequest(setup);
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    mergeCleanup(setup, planId);
    expect((await restoreKnowledgeStoreMigration(setup.context, { planId })).state).toBe(
      "restore_opened",
    );
    const branch = `lervo/knowledge-store-restore-${planId}`;
    expect(remoteFile(setup.remote, branch, rulePath)).toBe(ruleText);
    expect(remoteFile(setup.remote, branch, extraPath)).toBeNull();
  });

  it("writes a rule's lifecycle the store changed since apply into its frontmatter", async () => {
    const { context, storage, remote } = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(context);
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
    const opened = await restoreKnowledgeStoreMigration(context, { planId });
    expect(opened).toMatchObject({
      state: "restore_opened",
      carriedRuleIds: [ruleId],
      carriedSkills: [],
      notCarriedItems: [],
    });
    const branch = `lervo/knowledge-store-restore-${planId}`;
    const restoredRule = remoteFile(remote, branch, rulePath);
    expect(lifecycleOf(restoredRule)).toEqual({
      state: "retired",
      weight: "normal",
      dormantBecause: null,
    });
    // Only the frontmatter changed: the rule's statement is the store's.
    expect(restoredRule!.endsWith("# Keep replies short\n\nReply in two sentences.\n")).toBe(true);
  });

  it("carries nothing for a lifecycle the store changed and changed back", async () => {
    const { context, storage, forge } = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(context);
    for (const request of [
      { toState: "dormant", reason: "scope_unmatched" },
      { toState: "active", reason: "restored" },
    ] as const)
      await changeKnowledgeRule(storage, {
        ruleId,
        request: { kind: "state", ...request, by: "owner", evidenceRefs: [] },
      });
    expect(await restoreKnowledgeStoreMigration(context, { planId })).toMatchObject({
      state: "restored",
      notCarriedItems: [],
    });
    expect(forge.pulls.some((pull) => pull.head.startsWith("lervo/knowledge-store-restore-"))).toBe(
      false,
    );
  });

  it("writes back a learned skill the store wrote since apply and reports what it cannot carry", async () => {
    const { context, storage, remote } = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(context);
    const skill = new TextEncoder().encode(
      "---\nname: tidy-imports\ndescription: Sort imports before a commit.\n---\n\n# Tidy imports\n",
    );
    await storeWrite(storage, "lervo", [
      { itemId: `skill_${"1".repeat(24)}`, kind: "learned_skill", bytes: skill },
      {
        itemId: `catalog_${"2".repeat(24)}`,
        kind: "catalog_entry",
        bytes: new TextEncoder().encode("c\n"),
      },
    ]);
    const opened = await restoreKnowledgeStoreMigration(context, { planId });
    expect(opened).toMatchObject({
      state: "restore_opened",
      carriedRuleIds: [],
      carriedSkills: ["tidy-imports"],
      notCarriedItems: [
        { itemId: `catalog_${"2".repeat(24)}`, kind: "catalog_entry", reason: "kind_not_carried" },
      ],
    });
    const branch = `lervo/knowledge-store-restore-${planId}`;
    expect(remoteFile(remote, branch, ".agents/skills/tidy-imports/SKILL.md")).toBe(
      new TextDecoder().decode(skill),
    );
  });

  it("writes a moved skill the store renamed back to the path it moved from", async () => {
    const { storage } = await fixture();
    const path = ".agents/skills/tidy-imports/SKILL.md";
    const skillId = knowledgeSkillItemId("tidy-imports");
    const moved = "---\nname: tidy-imports\ndescription: Sort imports.\n---\n\n# Tidy imports\n";
    const bytes = new TextEncoder().encode(moved);
    await storeWrite(storage, "lervo", [{ itemId: skillId, kind: "learned_skill", bytes }]);
    const appliedVersion = readKnowledgeStore(storage).version;
    const renamed = moved.replace("name: tidy-imports", "name: tidy-sort");
    await storeWrite(storage, "lervo", [
      { itemId: skillId, kind: "learned_skill", bytes: new TextEncoder().encode(renamed) },
    ]);
    // A plan an earlier release applied, when a skill Lervo had learned still moved (ADR-1144).
    const plan = {
      planId: "kmp_test",
      items: [
        {
          itemId: skillId,
          kind: "learned_skill",
          path,
          contentHash: sha256(bytes),
          byteCount: bytes.byteLength,
          title: "tidy-imports",
          from: { source: "base_tree" },
          companions: [],
        },
      ],
    } as unknown as KnowledgeStoreMigrationPlan;
    const carry = await knowledgeChangedSinceApply(
      storage,
      readKnowledgeStore(storage),
      plan,
      appliedVersion,
    );
    expect(new TextDecoder().decode(carry.expected.get(path)?.bytes)).toBe(renamed);
    expect(carry.expected.has(".agents/skills/tidy-sort/SKILL.md")).toBe(false);
  });

  it("leaves a skill in the repository when the knowledge moves (ADR-1144)", async () => {
    const { checkout, context } = await fixture();
    const path = ".agents/skills/tidy-imports/SKILL.md";
    await write(checkout, path, "---\nname: tidy-imports\ndescription: Sort imports.\n---\n");
    git(checkout, "add", "-A");
    git(checkout, "commit", "--quiet", "-m", "docs: add a skill");
    git(checkout, "push", "--quiet", "origin", "main");
    await applyKnowledgeStoreMigration(context);
    const items = [...readKnowledgeStore(context.storage).items.values()];
    expect(items.length).toBeGreaterThan(0);
    expect(items.filter((item) => item.kind === "learned_skill")).toEqual([]);
  });
});
