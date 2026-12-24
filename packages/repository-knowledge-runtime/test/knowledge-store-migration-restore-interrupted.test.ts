// Restore under interruption and change: a run that stops at any step of the forge, a store or a
// cleanup that moves while restore works, and a base branch that moved on since the cleanup merged.
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { withKnowledgeFrozenList } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { writeOwnerKnowledgeRule } from "../src/knowledge-owner-writes.js";
import { knowledgeCleanupBranch } from "../src/knowledge-store-migration-cleanup-pull.js";
import type { KnowledgeStoreMigrationForge } from "../src/knowledge-store-migration-forge.js";
import { KnowledgeStoreMigrationGitError } from "../src/knowledge-store-migration-git.js";
import { revertKnowledgeCleanup } from "../src/knowledge-store-migration-revert.js";
import { restoreKnowledgeStoreMigration } from "../src/knowledge-store-migration-restore.js";
import { applyKnowledgeStoreMigration } from "../src/knowledge-store-migration.js";
import { readKnowledgeStore } from "../src/knowledge-store.js";
import {
  extraPath,
  fixture,
  git,
  mergePull,
  publicationPullRequest,
  remoteFile,
  removeKnowledgeStoreMigrationFixtures,
  rulePath,
  ruleText,
  stated,
  statedPath,
  statedText,
  storeWrite,
  type FakeForge,
  type Fixture,
} from "./knowledge-store-migration-fixture.js";

afterEach(removeKnowledgeStoreMigrationFixtures);

/**
 * The forge of one run that stops at its `call`th step, before or after that step took effect. A
 * stopped step never answers, so nothing after it runs, as when the process is killed.
 */
function stoppingForge(
  forge: FakeForge,
  call: number,
  when: "before" | "after",
): { forge: KnowledgeStoreMigrationForge; stopped: Promise<"stopped"> } {
  let calls = 0;
  let stop: (value: "stopped") => void;
  const stopped = new Promise<"stopped">((resolve) => (stop = resolve));
  const halt = () => {
    stop("stopped");
    return new Promise<never>(() => undefined);
  };
  const stopping = new Proxy(forge, {
    get(target, name) {
      const step = Reflect.get(target, name) as unknown;
      if (typeof step !== "function") return step;
      return async (...args: unknown[]) => {
        calls += 1;
        if (calls === call && when === "before") return halt();
        const result = (await step.apply(target, args)) as unknown;
        if (calls === call) return halt();
        return result;
      };
    },
  });
  return { forge: stopping, stopped };
}

/** Runs restore again and again, each run stopping one step later, until one run finishes. */
async function restoreThroughStops(setup: Fixture, planId: string) {
  for (let call = 1; ; call += 1)
    for (const when of ["before", "after"] as const) {
      const { forge, stopped } = stoppingForge(setup.forge, call, when);
      const result = await Promise.race([
        stopped,
        restoreKnowledgeStoreMigration({ ...setup.context, forge }, { planId }),
      ]);
      if (result !== "stopped") return { result, stops: call };
    }
}

const authority = ({ storage }: Fixture) =>
  readKnowledgeStore(storage).authorities.get(storage.manifest.projectId);

const restoredPhases = ({ storage }: Fixture, planId: string) =>
  readKnowledgeStore(storage)
    .migrations.get(planId)!
    .phases.filter((phase) => phase.phase === "restored").length;

async function commitToMain({ checkout }: Fixture, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) await writeFile(join(checkout, path), text);
  git(checkout, "add", "-A");
  git(checkout, "commit", "--quiet", "-m", "docs: edit");
  git(checkout, "push", "--quiet", "origin", "main");
}

// Each test builds branches in a bare remote; under a full parallel run that takes longer than 5 s.
describe("knowledge store restore, interrupted", { timeout: 60_000 }, () => {
  it("finishes before the cleanup merges after stopping at every step", async () => {
    const setup = await fixture();
    await publicationPullRequest(setup);
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    await rm(join(setup.checkout, rulePath));
    const { result, stops } = await restoreThroughStops(setup, planId);
    expect(result.state).toBe("restored");
    expect(stops).toBeGreaterThan(4);
    expect(await readFile(join(setup.checkout, rulePath), "utf8")).toBe(ruleText);
    expect(setup.forge.pulls.map((pull) => [pull.head, pull.state])).toEqual([
      ["lervo/knowledge-outputs", "open"],
      [knowledgeCleanupBranch(planId, 0), "closed"],
    ]);
    expect(authority(setup)).toBe("repository");
    expect(restoredPhases(setup, planId)).toBe(1);
  });

  it("carries a rule stated between stops through a merged cleanup, in one pull request", async () => {
    const setup = await fixture();
    await publicationPullRequest(setup);
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    mergePull(setup, knowledgeCleanupBranch(planId, 0));
    await storeWrite(setup.storage, "owner", [
      { itemId: stated, kind: "owner_rule", bytes: statedText(1) },
    ]);
    const opening = await restoreThroughStops(setup, planId);
    expect(opening.result.state).toBe("restore_pending");
    const branch = `lervo/knowledge-store-restore-${planId}`;
    expect(setup.forge.pulls.filter((pull) => pull.head === branch)).toHaveLength(1);
    // Stated again while the pull request is open, and the run that carries it stops too.
    await storeWrite(setup.storage, "owner", [
      { itemId: stated, kind: "owner_rule", bytes: statedText(2) },
    ]);
    expect((await restoreThroughStops(setup, planId)).result.state).toBe("restore_pending");
    expect(authority(setup)).toBe("store");
    mergePull(setup, branch);
    expect((await restoreThroughStops(setup, planId)).result.state).toBe("restored");
    expect(remoteFile(setup.remote, "main", rulePath)).toBe(ruleText);
    expect(remoteFile(setup.remote, "main", statedPath)).toBe(
      new TextDecoder().decode(statedText(2)),
    );
    expect(setup.forge.pulls.find((pull) => pull.number === 7)?.state).toBe("open");
    expect(authority(setup)).toBe("repository");
    expect(restoredPhases(setup, planId)).toBe(1);
  });

  it("carries a rule stated while restore takes its last steps", async () => {
    const setup = await fixture();
    await publicationPullRequest(setup);
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    const reopen = setup.forge.reopenPullRequest.bind(setup.forge);
    setup.forge.reopenPullRequest = async (number) => {
      await reopen(number);
      await storeWrite(setup.storage, "owner", [
        { itemId: stated, kind: "owner_rule", bytes: statedText(1) },
      ]);
    };
    expect(await restoreKnowledgeStoreMigration(setup.context, { planId })).toMatchObject({
      state: "restore_opened",
      carriedRuleIds: [stated],
    });
    expect(authority(setup)).toBe("store");
    mergePull(setup, `lervo/knowledge-store-restore-${planId}`);
    expect((await restoreKnowledgeStoreMigration(setup.context, { planId })).state).toBe(
      "restored",
    );
    expect(remoteFile(setup.remote, "main", statedPath)).toBe(
      new TextDecoder().decode(statedText(1)),
    );
  });

  it("refuses an owner rule whose store the restore left before the write", async () => {
    const setup = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    await restoreKnowledgeStoreMigration(setup.context, { planId });
    const { version } = readKnowledgeStore(setup.storage);
    await expect(
      writeOwnerKnowledgeRule(setup.storage, {
        statementId: "statement",
        ruleId: stated,
        text: new TextDecoder().decode(statedText(1)),
        supersedes: [],
        whileStoreAuthority: true,
      }),
    ).rejects.toMatchObject({ code: "knowledge_write_raced" });
    expect(readKnowledgeStore(setup.storage).version).toBe(version);
  });

  it("reverts a cleanup that merges while restore is closing it", async () => {
    const setup = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    const branch = knowledgeCleanupBranch(planId, 0);
    setup.forge.closePullRequest = async () => {
      mergePull(setup, branch);
      throw new Error("already merged");
    };
    expect((await restoreKnowledgeStoreMigration(setup.context, { planId })).state).toBe(
      "restore_opened",
    );
    expect(authority(setup)).toBe("store");
    expect(remoteFile(setup.remote, `lervo/knowledge-store-restore-${planId}`, rulePath)).toBe(
      ruleText,
    );
  });

  it("reverts a cleanup whose files changed since it merged, keeping the later text", async () => {
    const setup = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    const before = remoteFile(setup.remote, "main", ".prettierignore");
    const policy = remoteFile(setup.remote, "main", ".lervo/knowledge/policy.yaml")!;
    mergePull(setup, knowledgeCleanupBranch(planId, 0));
    const read = (path: string) => readFile(join(setup.checkout, path), "utf8");
    const guide = (await read("docs/guide.md")).replace("See ", "Please see ");
    await commitToMain(setup, {
      // A cleanup written before the move left this file alone holds a frozen list.
      ".prettierignore": withKnowledgeFrozenList(before!, ["docs/reviewed.md"]),
      "docs/reviewed.md": "# Reviewed\n\nEdited since.\n",
      "docs/guide.md": guide,
    });
    expect((await restoreKnowledgeStoreMigration(setup.context, { planId })).state).toBe(
      "restore_opened",
    );
    const branch = `lervo/knowledge-store-restore-${planId}`;
    expect(remoteFile(setup.remote, branch, rulePath)).toBe(ruleText);
    expect(remoteFile(setup.remote, branch, "docs/reviewed.md")).toBe(
      "# Reviewed\n\nEdited since.\n",
    );
    expect(remoteFile(setup.remote, branch, "docs/guide.md")).toBe(guide);
    expect(remoteFile(setup.remote, branch, ".prettierignore")).toBe(before);
    expect(remoteFile(setup.remote, branch, ".lervo/knowledge/policy.yaml")).toBe(policy);
    expect(setup.forge.bodies.at(-1)).toContain("- `docs/guide.md`");
  });

  it.each([
    ["the index is locked", 128],
    ["the disk is full", 1],
  ])("stops when the second revert fails for another reason: %s", async (reason, code) => {
    const setup = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    mergePull(setup, knowledgeCleanupBranch(planId, 0));
    const merge = git(setup.checkout, "rev-parse", "HEAD").trim();
    const guide = await readFile(join(setup.checkout, "docs/guide.md"), "utf8");
    await commitToMain(setup, { "docs/guide.md": guide.replace("See ", "Please see ") });
    const failure = new KnowledgeStoreMigrationGitError("revert", {
      cause: Object.assign(new Error(reason), { code }),
    });
    const run = async (args: string[]) => {
      if (args.includes("ours")) throw failure;
      try {
        return git(setup.checkout, ...args);
      } catch (error) {
        // `execFileSync` names the exit code `status`; the migration's own Git names it `code`.
        const cause = Object.assign(error as Error, { code: (error as { status: number }).status });
        throw new KnowledgeStoreMigrationGitError("revert", { cause });
      }
    };
    await expect(revertKnowledgeCleanup(run, setup.checkout, merge)).rejects.toBe(failure);
  });

  it("stops when the second revert meets a fatal error after leaving conflicts", async () => {
    const setup = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    mergePull(setup, knowledgeCleanupBranch(planId, 0));
    const merge = git(setup.checkout, "rev-parse", "HEAD").trim();
    await rm(join(setup.checkout, "docs/guide.md"));
    await commitToMain(setup, {});
    const failure = new KnowledgeStoreMigrationGitError("revert", {
      cause: Object.assign(new Error("fatal"), { code: 128 }),
    });
    const run = async (args: string[]) => {
      try {
        return git(setup.checkout, ...args);
      } catch (error) {
        if (args.includes("ours")) throw failure;
        const cause = Object.assign(error as Error, { code: (error as { status: number }).status });
        throw new KnowledgeStoreMigrationGitError("revert", { cause });
      }
    };
    await expect(revertKnowledgeCleanup(run, setup.checkout, merge)).rejects.toBe(failure);
  });

  it("keeps a document deleted since the cleanup rewrote its links", async () => {
    const setup = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    mergePull(setup, knowledgeCleanupBranch(planId, 0));
    await rm(join(setup.checkout, "docs/guide.md"));
    await commitToMain(setup, {});
    expect((await restoreKnowledgeStoreMigration(setup.context, { planId })).state).toBe(
      "restore_opened",
    );
    const branch = `lervo/knowledge-store-restore-${planId}`;
    expect(remoteFile(setup.remote, branch, "docs/guide.md")).toBeNull();
    expect(remoteFile(setup.remote, branch, rulePath)).toBe(ruleText);
  });

  it("records a restore whose cleanup someone already reverted by hand", async () => {
    const setup = await fixture();
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    mergePull(setup, knowledgeCleanupBranch(planId, 0));
    git(setup.checkout, "revert", "--no-edit", "-m", "1", "HEAD");
    git(setup.checkout, "push", "--quiet", "origin", "main");
    const pulls = setup.forge.pulls.length;
    expect((await restoreKnowledgeStoreMigration(setup.context, { planId })).state).toBe(
      "restored",
    );
    expect(setup.forge.pulls).toHaveLength(pulls);
    expect(remoteFile(setup.remote, "main", rulePath)).toBe(ruleText);
  });

  it("names a publication pull request still closed when run again after the record", async () => {
    const setup = await fixture();
    await publicationPullRequest(setup);
    const { planId } = await applyKnowledgeStoreMigration(setup.context);
    setup.forge.pulls.find((pull) => pull.number === 7)!.headRevision = "f".repeat(40);
    await restoreKnowledgeStoreMigration(setup.context, { planId });
    expect(await restoreKnowledgeStoreMigration(setup.context, { planId })).toMatchObject({
      state: "restored",
      notReopenedPublicationPullRequests: [7],
      notReopenedPublicationFiles: [extraPath],
    });
  });
});
