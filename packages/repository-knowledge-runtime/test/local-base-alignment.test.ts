import { readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { baseBranchCommits } from "../src/base-branch-commits.js";
import { checkoutOnBaseBranch } from "../src/checkout-base-branch.js";
import { knowledgeEffectPreflight } from "../src/knowledge-effect-guard.js";
import type { KnowledgePublicationHistoryEntry } from "../src/knowledge-publication-forge.js";
import {
  deriveKnowledgePublicationHistory,
  renderKnowledgePublicationRecord,
} from "../src/knowledge-publication-history.js";
import { localPatches, recordedCarried } from "../src/knowledge-publication-pull-patches.js";
import { readKnowledgePublicationState } from "../src/knowledge-publication-state.js";
import {
  acknowledgeKnowledgePublicationAttention,
  readKnowledgePublicationAcknowledged,
} from "../src/knowledge-publication-tracking.js";
import {
  alignAndRecordLocalBase,
  alignLocalBase,
  nextLocalBaseRecord,
} from "../src/local-base-alignment.js";
import {
  advanceRemoteMain,
  commit,
  developer,
  git,
  knowledge,
  remoteMain,
  setup,
} from "./knowledge-publication-fixture.js";

const settings = {
  remote: "origin",
  baseBranch: "main",
  branch: "lervo/knowledge-outputs",
  merge: "never" as const,
  scope: "delegation" as const,
};
const none = { published: new Set<string>(), excluded: new Set<string>(), publicationOpen: false };
const carrying = (published: string[]) => ({ ...none, published: new Set(published) });
const head = (root: string) => git(root, ["rev-parse", "HEAD"]);
const fetch = (root: string) => git(root, ["fetch", "--quiet", "origin"]);
const leftWorktrees = async () =>
  (await readdir(tmpdir())).filter((name) => name.startsWith("lervo-base-alignment-"));

describe("ADR-0704: the local base follows the remote base", () => {
  it("fast-forwards a base that holds nothing else", { timeout: 60_000 }, async () => {
    const { root, remote } = await setup();
    await advanceRemoteMain(remote, "docs/other.md", "# Other\n");
    await fetch(root);
    const before = await head(root);
    expect(await alignLocalBase(root, settings, none)).toEqual({
      status: "moved",
      from: before,
      to: await remoteMain(remote),
      replayed: 0,
      rewritten: false,
    });
    expect(await head(root)).toBe(await remoteMain(remote));
    expect(await alignLocalBase(root, settings, none)).toEqual({ status: "current" });
  });

  it(
    "keeps the commits an open publication carries in place, and holds the branch visibly",
    { timeout: 60_000 },
    async () => {
      const { root, remote } = await setup();
      await commit(root, "docs/runtime.md", "# Runtime\n\nLervo.\n", knowledge);
      const tip = await head(root);
      const open = { ...none, publicationOpen: true };
      expect(await alignLocalBase(root, settings, open)).toEqual({ status: "current" });
      await advanceRemoteMain(remote, "docs/other.md", "# Other\n");
      await fetch(root);
      expect(await alignLocalBase(root, settings, open)).toEqual({
        status: "held",
        reason: "publication_open",
        head: tip,
      });
      expect(await head(root)).toBe(tip);
    },
  );

  // Bora's reproduction on #1053: a commit no open publication carries never moved again, so
  // waiting for it froze the checkout behind origin/main without a word.
  it(
    "replays every unpublished commit while no publication is open, however far the base moved",
    { timeout: 60_000 },
    async () => {
      const { root, remote } = await setup();
      await commit(root, "docs/runtime.md", "# Runtime\n\nLervo.\n", knowledge);
      const tip = await head(root);
      for (let n = 0; n < 5; n += 1)
        await advanceRemoteMain(remote, `docs/other-${n}.md`, `# ${n}\n`);
      await fetch(root);
      expect(await alignLocalBase(root, settings, none)).toMatchObject({
        status: "moved",
        from: tip,
        replayed: 1,
        rewritten: true,
      });
      expect(await git(root, ["rev-parse", "HEAD^"])).toBe(await remoteMain(remote));
      expect(await git(root, ["show", "HEAD:docs/runtime.md"])).toBe("# Runtime\n\nLervo.");
    },
  );

  // Bora's third reproduction on #1053: dropping a declined effect commit removed the effect,
  // ADR-0610 applied it again, and the next move dropped it again, cycle after cycle.
  it(
    "replays a declined commit, so the effect it carries stays in the checkout",
    { timeout: 60_000 },
    async () => {
      const { root, remote } = await setup();
      await commit(root, "docs/runtime.md", "# Runtime\n\nLervo.\n", knowledge);
      for (let cycle = 0; cycle < 3; cycle += 1) {
        await advanceRemoteMain(remote, `docs/other-${cycle}.md`, `# ${cycle}\n`);
        await fetch(root);
        // A decline excludes nothing from the move; it only keeps the commit unpublished.
        expect(await alignLocalBase(root, settings, none)).toMatchObject({
          status: "moved",
          replayed: 1,
          rewritten: true,
        });
        expect(await git(root, ["show", "HEAD:docs/runtime.md"])).toBe("# Runtime\n\nLervo.");
        expect(await git(root, ["rev-list", "--count", "origin/main..HEAD"])).toBe("1");
      }
    },
  );

  it(
    "replays what is still unpublished once a publication landed, and names the undo in the reflog",
    { timeout: 60_000 },
    async () => {
      const { root, remote } = await setup();
      await commit(root, "docs/a.md", "# A\n", knowledge);
      const published = await head(root);
      await commit(root, "docs/runtime.md", "# Runtime\n\nLervo.\n", knowledge);
      const lervo = await head(root);
      // A squash landed the first commit: the remote holds its bytes, not its patch or ancestry.
      await advanceRemoteMain(remote, "docs/a.md", "# A\n");
      await advanceRemoteMain(remote, "docs/other.md", "# Other\n");
      await fetch(root);
      const moved = await alignLocalBase(root, settings, carrying([published]));
      expect(moved).toMatchObject({ status: "moved", from: lervo, replayed: 1, rewritten: true });
      expect(await git(root, ["rev-parse", "HEAD^"])).toBe(await remoteMain(remote));
      expect(await git(root, ["show", "HEAD:docs/runtime.md"])).toBe("# Runtime\n\nLervo.");
      expect(await git(root, ["log", "-1", "--format=%ae %ce %s"])).toBe(
        "knowledge@lervo.invalid knowledge@lervo.invalid docs: apply reviewed background knowledge",
      );
      expect(await git(root, ["status", "--porcelain"])).toBe("");
      expect(await git(root, ["reflog", "-1", "--format=%gs", "main"])).toContain(
        "lervo: keep the base branch at its remote copy",
      );
      expect(await git(root, ["rev-parse", "main@{1}"])).toBe(lervo);
      // The base plus exactly Lervo's unpublished commits stays as it is.
      expect(await alignLocalBase(root, settings, none)).toEqual({ status: "current" });
      expect(await leftWorktrees()).toEqual([]);
      expect(await git(root, ["worktree", "list", "--porcelain"])).not.toContain("detached");
    },
  );

  it(
    "drops commits a merged publication carried, superseded ones, and ones already upstream",
    { timeout: 60_000 },
    async () => {
      const { root, remote } = await setup();
      await commit(root, "docs/a.md", "# A\n", knowledge);
      const published = await head(root);
      await commit(root, "docs/b.md", "# B\n", knowledge);
      const superseded = await head(root);
      await commit(root, "docs/c.md", "# C\n", knowledge);
      // The remote already holds the last change by patch, as a rebase merge lands it.
      await advanceRemoteMain(remote, "docs/c.md", "# C\n");
      await fetch(root);
      const moved = await alignLocalBase(root, settings, {
        ...none,
        published: new Set([published]),
        excluded: new Set([superseded]),
      });
      expect(moved).toMatchObject({ status: "moved", to: await remoteMain(remote), replayed: 0 });
      expect(await head(root)).toBe(await remoteMain(remote));
    },
  );

  it(
    "never moves past the owner's commit, and holds Lervo's effects on top of it",
    { timeout: 60_000 },
    async () => {
      const { root, remote } = await setup();
      await commit(root, "src/app.ts", "export {};\n", developer, "feat: local work");
      await commit(root, "docs/runtime.md", "# Runtime\n\nLervo.\n", knowledge);
      const tip = await head(root);
      await advanceRemoteMain(remote, "docs/other.md", "# Other\n");
      await fetch(root);
      expect(await alignLocalBase(root, settings, none)).toEqual({
        status: "held",
        reason: "other_commits",
        head: tip,
      });
      expect(await head(root)).toBe(tip);
      expect(await checkoutOnBaseBranch(root)).toEqual({
        onBase: false,
        branch: "main",
        base: "main",
        otherCommits: 1,
      });
      expect(await knowledgeEffectPreflight(root, ["docs/runtime.md"])).toEqual({
        reason: "commit_unavailable",
        detail: "base_has_other_commits",
      });
    },
  );

  it(
    "drops the owner's commit once the remote holds its change by content, as after a squash",
    { timeout: 60_000 },
    async () => {
      const { root, remote } = await setup();
      await commit(root, "src/app.ts", "export {};\n", developer, "feat: local work");
      await commit(root, "src/app.ts", "export const x = 1;\n", developer, "feat: more work");
      await advanceRemoteMain(remote, "src/app.ts", "export const x = 1;\n");
      await fetch(root);
      expect(await checkoutOnBaseBranch(root)).toEqual({ onBase: true });
      expect(await alignLocalBase(root, settings, none)).toMatchObject({ status: "moved" });
      expect(await head(root)).toBe(await remoteMain(remote));
    },
  );

  it(
    "holds a merge commit, whose change has no patch to compare",
    { timeout: 60_000 },
    async () => {
      const { root, remote } = await setup();
      await commit(root, "docs/local.md", "# Local\n", developer, "docs: local");
      await advanceRemoteMain(remote, "docs/other.md", "# Other\n");
      await fetch(root);
      await git(root, ["merge", "--quiet", "--no-edit", "origin/main"]);
      await advanceRemoteMain(remote, "docs/third.md", "# Third\n");
      await fetch(root);
      expect(await alignLocalBase(root, settings, none)).toMatchObject({
        status: "held",
        reason: "other_commits",
      });
      expect((await checkoutOnBaseBranch(root)).onBase).toBe(false);
    },
  );

  it(
    "leaves the base as it is when a Lervo commit no longer applies on the remote base",
    { timeout: 60_000 },
    async () => {
      const { root, remote } = await setup();
      await commit(root, "docs/a.md", "# A\n", knowledge);
      const published = await head(root);
      await commit(root, "docs/runtime.md", "# Runtime\n\nLervo.\n", knowledge);
      const tip = await head(root);
      await advanceRemoteMain(remote, "docs/runtime.md", "# Runtime\n\nA person's edit.\n");
      await fetch(root);
      expect(await alignLocalBase(root, settings, carrying([published]))).toEqual({
        status: "held",
        reason: "replay_conflict",
        head: tip,
      });
      expect(await head(root)).toBe(tip);
      expect(await git(root, ["status", "--porcelain"])).toBe("");
      expect(await leftWorktrees()).toEqual([]);
    },
  );

  it(
    "keeps the owner's uncommitted edit, and moves once it no longer stands in the way",
    { timeout: 60_000 },
    async () => {
      const { root, remote } = await setup();
      const tip = await head(root);
      await advanceRemoteMain(remote, "docs/other.md", "# Other\n");
      await fetch(root);
      // `reset --keep` refuses to overwrite the owner's file at a path the move changes.
      await writeFile(resolve(root, "docs/other.md"), "My draft.\n");
      expect(await alignLocalBase(root, settings, none)).toEqual({
        status: "held",
        reason: "local_changes",
        head: tip,
      });
      expect(await head(root)).toBe(tip);
      expect(await git(root, ["status", "--porcelain"])).toBe("?? docs/other.md");
      await rm(resolve(root, "docs/other.md"));
      expect(await alignLocalBase(root, settings, none)).toMatchObject({ status: "moved" });
    },
  );

  it("does nothing off the base branch or without a remote base", { timeout: 60_000 }, async () => {
    const { root } = await setup();
    await git(root, ["checkout", "--quiet", "-b", "feature/owner-work"]);
    expect(await alignLocalBase(root, settings, none)).toEqual({ status: "not_on_base" });
    await git(root, ["checkout", "--quiet", "main"]);
    await git(root, ["update-ref", "-d", "refs/remotes/origin/main"]);
    expect(await alignLocalBase(root, settings, none)).toEqual({ status: "no_remote_base" });
  });
});

describe("reading what the base branch holds", () => {
  it("treats a Git error as an error, never as a branch of Lervo's commits only", async () => {
    const { root } = await setup();
    await commit(root, "src/app.ts", "export {};\n", developer, "feat: local work");
    await expect(baseBranchCommits(root, "0".repeat(40), "HEAD")).rejects.toThrow();
  });
});

describe("a recorded decline outlives the commits it names (ADR-0704)", () => {
  // Bora's reproduction on #1053 (pli_7f357910), with its last expectation inverted: once the
  // replayed-away commits are pruned and the history cache is rebuilt, the record's own patches
  // still name what the declined pull request carried.
  it("holds after a replay, git gc, and a rebuilt cache", { timeout: 60_000 }, async () => {
    const { root, remote } = await setup();
    await commit(root, "docs/runtime.md", "# Runtime\n\nLervo.\n", knowledge);
    const declinedSha = await head(root);
    const patch = (await localPatches(root, [declinedSha])).get(declinedSha)!.patch;
    const closed = {
      number: 3,
      merged: false,
      headSha: "f".repeat(40),
      mergeCommit: null,
      mergedAt: null,
      updatedAt: "2026-12-04T00:00:00.000Z",
      // As the publisher now writes it: each commit with its patch.
      record: `## Summary\n\n${renderKnowledgePublicationRecord({
        head: "f".repeat(40),
        commits: [declinedSha],
        patches: [patch],
      })}\n`,
    } as KnowledgePublicationHistoryEntry;
    const entries = new Map([[3, closed]]);
    const declinedCount = async (carried: Map<number, string[]>, recorded: Map<number, string[]>) =>
      deriveKnowledgePublicationHistory({
        entries: [closed],
        carried,
        local: await localPatches(root, [await head(root)]),
        after: new Set(),
        closures: new Map([[3, "person" as const]]),
        recorded,
      }).declined.length;

    const cached = await recordedCarried(root, [3], entries);
    await advanceRemoteMain(remote, "docs/other.md", "# Other\n");
    await fetch(root);
    await alignLocalBase(root, settings, none);
    expect(await head(root)).not.toBe(declinedSha);
    expect(await declinedCount(cached.patches, cached.commits)).toBe(1);

    await git(root, ["reflog", "expire", "--expire-unreachable=now", "--all"]);
    await git(root, ["gc", "--quiet", "--prune=now"]);
    await expect(git(root, ["cat-file", "-e", `${declinedSha}^{commit}`])).rejects.toThrow();
    const rebuilt = await recordedCarried(root, [3], entries);
    expect(await declinedCount(rebuilt.patches, rebuilt.commits)).toBe(1);
  });
});

describe("the publication cycle keeps the local base current", () => {
  // Bora's second reproduction on #1053: a decline known only by the commit ids of a record whose
  // head GitHub no longer serves was lost once a replay gave those commits new ids.
  it(
    "keeps a decline after a replay gives its commits new ids, also when GitHub drops the head",
    { timeout: 60_000 },
    async () => {
      const { root, remote, forge, publish } = await setup({ merge: "never" });
      await commit(root, "docs/runtime.md", "# Runtime\n\nLervo.\n", knowledge);
      const declined = await head(root);
      await publish();
      await forge.closeByPerson(1);
      forge.unservedPullHeads.add(1);
      await expect(publish()).resolves.toMatchObject({
        state: { declined: [{ pullRequestNumber: 1, commitCount: 1 }] },
      });
      for (let cycle = 0; cycle < 2; cycle += 1) {
        await advanceRemoteMain(remote, `docs/other-${cycle}.md`, `# ${cycle}\n`);
        await fetch(root);
        await expect(publish()).resolves.toMatchObject({
          state: { status: "idle", declined: [{ pullRequestNumber: 1, commitCount: 1 }] },
        });
        // The replay moved the declined commit onto the new base under a new id; it stays.
        expect(await git(root, ["rev-parse", "HEAD^"])).toBe(await remoteMain(remote));
        expect(await head(root)).not.toBe(declined);
        expect(await git(root, ["show", "HEAD:docs/runtime.md"])).toBe("# Runtime\n\nLervo.");
        expect(forge.pullRequests).toHaveLength(1);
      }
    },
  );

  it(
    "moves the base before it publishes, and records a hold until it ends",
    { timeout: 60_000 },
    async () => {
      const { root, remote, publish } = await setup({ merge: "never" });
      await advanceRemoteMain(remote, "docs/other.md", "# Other\n");
      await fetch(root);
      await publish();
      expect(await head(root)).toBe(await remoteMain(remote));

      await commit(root, "src/app.ts", "export {};\n", developer, "feat: local work");
      const tip = await head(root);
      await advanceRemoteMain(remote, "docs/third.md", "# Third\n");
      await fetch(root);
      await publish();
      const held = await readKnowledgePublicationState(root);
      expect(held?.localBase).toMatchObject({ reason: "other_commits", head: tip });
      // A later cycle with the same hold keeps when it began.
      await publish();
      expect((await readKnowledgePublicationState(root))?.localBase).toEqual(held?.localBase);

      await git(root, ["reset", "--hard", "--quiet", "origin/main"]);
      await publish();
      expect((await readKnowledgePublicationState(root))?.localBase).toBeUndefined();
    },
  );
});

describe("the publication state's local base record", () => {
  const since = "2026-12-04T00:00:00.000Z";
  const later = "2026-12-04T01:00:00.000Z";
  const hold = { reason: "other_commits" as const, head: "a".repeat(40), since };
  const lastMove = { from: "c".repeat(40), to: "d".repeat(40), replayed: 1, at: since };
  it("keeps one hold while it lasts and ends it once the base follows", () => {
    const again = {
      status: "held" as const,
      reason: "other_commits" as const,
      head: "b".repeat(40),
    };
    expect(nextLocalBaseRecord({ localBase: hold }, again, later)).toEqual({ localBase: hold });
    expect(
      nextLocalBaseRecord(
        { localBase: hold },
        { status: "held", reason: "replay_conflict", head: "b".repeat(40) },
        later,
      ),
    ).toEqual({ localBase: { reason: "replay_conflict", head: "b".repeat(40), since: later } });
    for (const status of ["current", "pending", "no_remote_base"] as const)
      expect(nextLocalBaseRecord({ localBase: hold }, { status }, later)).toEqual({});
    // An alignment that failed or could not look says nothing new.
    const previous = { localBase: hold, localBaseMove: lastMove };
    expect(nextLocalBaseRecord(previous, null, later)).toBe(previous);
    expect(nextLocalBaseRecord(previous, { status: "not_on_base" }, later)).toBe(previous);
  });

  it("records a move that rewrote the branch, and keeps the last one through a fast-forward", () => {
    const moved = (rewritten: boolean) => ({
      status: "moved" as const,
      from: "e".repeat(40),
      to: "f".repeat(40),
      replayed: rewritten ? 2 : 0,
      rewritten,
    });
    expect(nextLocalBaseRecord({ localBase: hold }, moved(true), later)).toEqual({
      localBaseMove: { from: "e".repeat(40), to: "f".repeat(40), replayed: 2, at: later },
    });
    expect(nextLocalBaseRecord({ localBaseMove: lastMove }, moved(false), later)).toEqual({
      localBaseMove: lastMove,
    });
  });

  // Bora's reproduction on #1053: a move of the owner's checked-out branch left no record.
  it(
    "writes the move with its undo at once, even when the cycle ends early",
    { timeout: 60_000 },
    async () => {
      const { root, remote, publish } = await setup({ merge: "never" });
      await publish();
      await commit(root, "docs/a.md", "# A\n", knowledge);
      const published = await head(root);
      await commit(root, "docs/runtime.md", "# Runtime\n\nLervo.\n", knowledge);
      const before = await head(root);
      await advanceRemoteMain(remote, "docs/a.md", "# A\n");
      await fetch(root);
      const previous = await readKnowledgePublicationState(root);
      const record = await alignAndRecordLocalBase(root, settings, previous, {
        carried: carrying([published]),
        at: later,
      });
      const after = await head(root);
      expect(after).not.toBe(before);
      expect(record).toEqual({
        localBaseMove: { from: before, to: after, replayed: 1, at: later },
      });
      expect((await readKnowledgePublicationState(root))?.localBaseMove).toEqual(
        record.localBaseMove,
      );
      // The owner's acknowledgement names the move it ends.
      await expect(
        acknowledgeKnowledgePublicationAttention(root, await readKnowledgePublicationState(root)),
      ).resolves.toMatchObject({ localBaseMove: after });
      expect((await readKnowledgePublicationAcknowledged(root))?.localBaseMove).toBe(after);
    },
  );
});
