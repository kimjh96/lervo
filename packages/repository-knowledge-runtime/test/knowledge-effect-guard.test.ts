import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { holdRepository } from "@lervo/repository-registry";
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyCommittedKnowledgeEffect,
  knowledgeEffectPreflight,
  knowledgeEffectUserPaths,
} from "../src/knowledge-effect-guard.js";
import { KNOWLEDGE_STORE_VIEW_DIRECTORY } from "../src/knowledge-store-view-location.js";

const roots: string[] = [];
const previousStateDirectory = process.env.LERVO_USER_STATE_DIRECTORY;
afterEach(async () => {
  if (previousStateDirectory === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = previousStateDirectory;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const environment = {
  ...process.env,
  GIT_AUTHOR_NAME: "Owner",
  GIT_AUTHOR_EMAIL: "owner@example.invalid",
  GIT_COMMITTER_NAME: "Owner",
  GIT_COMMITTER_EMAIL: "owner@example.invalid",
};

function git(root: string, args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { env: environment, encoding: "utf8" });
}

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-effect-guard-"));
  roots.push(root);
  git(root, ["init", "-q", "-b", "main"]);
  await writeFile(resolve(root, "NOTE.md"), "# Note\n\nThe owner's words.\n");
  await writeFile(resolve(root, "README.md"), "# Readme\n\nSee NOTE.md.\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "start"]);
  return root;
}

const notice = {
  effect: "repository_layout" as const,
  planId: "klayout_fixture",
  reason: "moved 1 document",
  crossCheck: "fixture reviewer agreed",
};

const NOTE = "# Note\n\nThe owner's words.\n";
const README = "# Readme\n\nSee NOTE.md.\n";
const LINKED = "# Readme\n\nSee docs/notes/NOTE.md.\n";
const MOVE = new Map([
  ["NOTE.md", null],
  ["docs/notes/NOTE.md", sha256(NOTE)],
  ["README.md", sha256(LINKED)],
]);

async function move(root: string): Promise<string> {
  await mkdir(resolve(root, "docs/notes"), { recursive: true });
  await writeFile(resolve(root, "docs/notes/NOTE.md"), NOTE);
  await rm(resolve(root, "NOTE.md"));
  await writeFile(resolve(root, "README.md"), LINKED);
  return "moved";
}

describe("undoable knowledge effects (ADR-0561)", () => {
  it("counts only user paths and holds an effect over uncommitted user work", async () => {
    const root = await repository();
    expect(
      knowledgeEffectUserPaths(["NOTE.md", ".lervo/knowledge/x.yaml", "docs/knowledge/a.md"]),
    ).toEqual(["NOTE.md"]);
    expect(await knowledgeEffectPreflight(root, ["NOTE.md", "docs/notes/NOTE.md"])).toBeNull();
    // An unsaved owner edit would enter Lervo's commit and be lost by its undo.
    await writeFile(resolve(root, "NOTE.md"), "# Note\n\nAn unsaved edit.\n");
    await writeFile(resolve(root, "DRAFT.md"), "# Draft\n");
    expect(await knowledgeEffectPreflight(root, ["NOTE.md", "DRAFT.md", "README.md"])).toEqual({
      reason: "paths_uncommitted",
      paths: ["DRAFT.md", "NOTE.md"].sort(),
    });
    // Lervo's own state never holds an effect.
    await mkdir(resolve(root, ".lervo"), { recursive: true });
    await writeFile(resolve(root, ".lervo/generated.json"), "{}\n");
    expect(await knowledgeEffectPreflight(root, ["README.md", ".lervo/generated.json"])).toBeNull();
  });

  it("refuses an effect that cannot land as its own commit", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-effect-guard-plain-"));
    roots.push(root);
    expect(await knowledgeEffectPreflight(root, ["NOTE.md"])).toMatchObject({
      reason: "commit_unavailable",
    });
  });

  it("commits an applied effect, and restores every path when the commit does not land", async () => {
    const root = await repository();
    const applied = await applyCommittedKnowledgeEffect({
      repositoryRoot: root,
      writes: MOVE,
      notice,
      apply: () => move(root),
    });
    expect(applied.receipt).toBe("moved");
    const { commit } = applied;
    if (commit.status !== "committed") throw new Error("The effect did not land as a commit.");
    expect(git(root, ["rev-parse", "HEAD"]).trim()).toBe(commit.after);
    expect(git(root, ["log", "-1", "--format=%(trailers:key=Lervo-Effect,valueonly)"]).trim()).toBe(
      "repository_layout",
    );

    // A concurrent Git operation that appears after the apply makes the commit fail; nothing may
    // stay applied without it. Owner commit hooks no longer can, since Lervo skips them.
    git(root, ["reset", "-q", "--hard", commit.before]);
    const lock = resolve(root, ".git", "index.lock");
    await expect(
      applyCommittedKnowledgeEffect({
        repositoryRoot: root,
        writes: MOVE,
        notice,
        apply: async () => {
          const receipt = await move(root);
          await writeFile(lock, "");
          return receipt;
        },
      }),
    ).rejects.toMatchObject({ code: "knowledge_effect_commit_failed" });
    await rm(lock);
    expect(await readFile(resolve(root, "NOTE.md"), "utf8")).toBe("# Note\n\nThe owner's words.\n");
    expect(await readFile(resolve(root, "README.md"), "utf8")).toBe("# Readme\n\nSee NOTE.md.\n");
    await expect(readFile(resolve(root, "docs/notes/NOTE.md"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(git(root, ["status", "--porcelain"]).trim()).toBe("");
  });

  it("restores every path when the apply throws after its writes, as on a lost lease", async () => {
    const root = await repository();
    await expect(
      applyCommittedKnowledgeEffect({
        repositoryRoot: root,
        writes: MOVE,
        notice,
        apply: async (onWritesKept) => {
          await move(root);
          onWritesKept();
          // The lease check after the writes finds another host owning convergence.
          throw new Error("convergence ownership lost");
        },
      }),
    ).rejects.toThrow("convergence ownership lost");
    expect(await readFile(resolve(root, "NOTE.md"), "utf8")).toBe("# Note\n\nThe owner's words.\n");
    expect(await readFile(resolve(root, "README.md"), "utf8")).toBe("# Readme\n\nSee NOTE.md.\n");
    await expect(readFile(resolve(root, "docs/notes/NOTE.md"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(git(root, ["status", "--porcelain"]).trim()).toBe("");
  });

  it.each(["wrote nothing", "left its writes in place"])(
    "leaves what another process put at its paths unless the failed apply %s",
    async (own) => {
      const root = await repository();
      await expect(
        applyCommittedKnowledgeEffect({
          repositoryRoot: root,
          writes: MOVE,
          notice,
          apply: async (onWritesKept) => {
            // Another process lands the very bytes this effect planned.
            await move(root);
            if (own === "left its writes in place") onWritesKept();
            throw new Error("the plan is stale");
          },
        }),
      ).rejects.toThrow("the plan is stale");
      const left = own === "wrote nothing";
      expect(await readFile(resolve(root, "README.md"), "utf8")).toBe(left ? LINKED : README);
      expect(existsSync(resolve(root, "docs/notes/NOTE.md"))).toBe(left);
      expect(existsSync(resolve(root, "NOTE.md"))).toBe(!left);
    },
  );

  it.each(["the lease is lost", "the commit does not land"])(
    "keeps a save made while the effect ran when %s, and names it",
    async (cause) => {
      const root = await repository();
      const saved = "# Readme\n\nThe owner saved this meanwhile.\n";
      const lock = resolve(root, ".git", "index.lock");
      await expect(
        applyCommittedKnowledgeEffect({
          repositoryRoot: root,
          writes: MOVE,
          notice,
          apply: async (onWritesKept) => {
            await move(root);
            onWritesKept();
            await writeFile(resolve(root, "README.md"), saved);
            if (cause === "the lease is lost") throw new Error("convergence ownership lost");
            await writeFile(lock, "");
          },
        }),
      ).rejects.toThrow("so Lervo left them as they are: README.md.");
      await rm(lock, { force: true });
      expect(await readFile(resolve(root, "README.md"), "utf8")).toBe(saved);
      expect(await readFile(resolve(root, "NOTE.md"), "utf8")).toBe(NOTE);
      expect(git(root, ["status", "--porcelain"]).trim()).toBe("M README.md");
    },
  );

  it("applies nothing once the owner holds the repository, even after planning", async () => {
    const root = await repository();
    process.env.LERVO_USER_STATE_DIRECTORY = await mkdtemp(resolve(tmpdir(), "lervo-guard-hold-"));
    roots.push(process.env.LERVO_USER_STATE_DIRECTORY);
    await holdRepository({ repositoryRoot: root, reason: "deferred" });
    expect(await knowledgeEffectPreflight(root, ["NOTE.md"])).toEqual({ reason: "owner_hold" });
    let applied = false;
    await expect(
      applyCommittedKnowledgeEffect({
        repositoryRoot: root,
        writes: new Map([["NOTE.md", sha256(NOTE)]]),
        notice,
        apply: async () => {
          applied = true;
        },
      }),
    ).rejects.toMatchObject({ code: "repository_owner_hold" });
    expect(applied).toBe(false);
  });

  it("applies an effect in the store view, detached by design, but not in an owner's detached checkout", async () => {
    const checkout = await realpath(await repository());
    const directory = resolve(checkout, KNOWLEDGE_STORE_VIEW_DIRECTORY);
    const view = resolve(directory, "tree");
    await mkdir(directory, { recursive: true });
    git(checkout, ["worktree", "add", "-q", "--detach", view, "HEAD"]);
    await writeFile(
      resolve(directory, "view.json"),
      `${JSON.stringify({ schemaVersion: 1, checkoutRoot: checkout, viewRoot: view, baseCommit: null, baseDigest: null, baseProposals: {} })}\n`,
    );
    expect(await knowledgeEffectPreflight(view, ["NOTE.md"])).toBeNull();
    const landed = await applyCommittedKnowledgeEffect({
      repositoryRoot: view,
      writes: new Map([["NOTE.md", sha256("# Note\n\nMoved by Lervo.\n")]]),
      notice,
      apply: () => writeFile(resolve(view, "NOTE.md"), "# Note\n\nMoved by Lervo.\n"),
    });
    // The view's base is the undo point, and harvest, not a commit, carries the change.
    expect(landed.commit).toEqual({ status: "not_committed", reason: "store_view" });
    expect(git(view, ["status", "--porcelain"]).trim()).toBe("M NOTE.md");
    // A refused effect there leaves the bytes another process landed, as in a checkout.
    await expect(
      applyCommittedKnowledgeEffect({
        repositoryRoot: view,
        writes: new Map([["README.md", sha256(LINKED)]]),
        notice,
        apply: async () => {
          await writeFile(resolve(view, "README.md"), LINKED);
          throw new Error("the plan is stale");
        },
      }),
    ).rejects.toThrow("the plan is stale");
    expect(await readFile(resolve(view, "README.md"), "utf8")).toBe(LINKED);
    // The owner's own detached HEAD still never receives Lervo's effect (ADR-0610).
    git(checkout, ["checkout", "-q", "--detach"]);
    expect(await knowledgeEffectPreflight(checkout, ["NOTE.md"])).toEqual({
      reason: "commit_unavailable",
      detail: "not_on_base",
    });
  });

  it("keeps an effect that leaves nothing for Git to commit", async () => {
    const root = await repository();
    const unchanged = await applyCommittedKnowledgeEffect({
      repositoryRoot: root,
      writes: new Map([["NOTE.md", sha256(NOTE)]]),
      notice,
      apply: async () => "unchanged",
    });
    expect(unchanged).toEqual({
      receipt: "unchanged",
      commit: { status: "not_committed", reason: "nothing_to_commit" },
    });
  });
});
