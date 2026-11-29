import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  keepRetiredChanges,
  readRetiredChanges,
  RETIRED_CHANGES_PREFIX,
  RetiredChangesNotRestored,
  restoreRetiredChanges,
} from "../src/retired-workspace-changes.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

/** A repository with two tracked files and a worktree on a hosted branch with one commit. */
async function repository() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "lervo-restore-")));
  roots.push(base);
  const root = join(base, "repo");
  const worktree = join(base, "wt", "old");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "user.name", "Test");
  await writeFile(join(root, "README.md"), "hello\n");
  await writeFile(join(root, "gone.txt"), "remove me\n");
  await writeFile(join(root, ".gitignore"), ".lervo/state/\n.env\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  git(root, "worktree", "add", "-q", "-b", "lervo/fix-the-build-1a2b3c", worktree);
  await writeFile(join(worktree, "work.txt"), "committed\n");
  git(worktree, "add", "work.txt");
  git(worktree, "commit", "-q", "-m", "work");
  return { base, root, worktree };
}

const status = (worktree: string) =>
  git(worktree, "status", "--porcelain", "--untracked-files=all")
    .split("\n")
    .filter((line) => line !== "")
    .toSorted();

describe("putting a retired workspace's kept changes back", () => {
  it("reads the kept commit and its parent, and restores the changes uncommitted at the parent", async () => {
    const { base, root, worktree } = await repository();
    const head = git(worktree, "rev-parse", "HEAD");
    await writeFile(join(worktree, "README.md"), "hello, changed\n");
    await rm(join(worktree, "gone.txt"));
    await mkdir(join(worktree, "notes"));
    await writeFile(join(worktree, "notes", "new.md"), "untracked\n");
    await writeFile(join(worktree, ".env"), "SECRET=1\n");
    const before = status(worktree);
    await keepRetiredChanges(root, worktree, "wsp_old");
    git(root, "worktree", "remove", "--force", worktree);

    const kept = await readRetiredChanges(root, "wsp_old");
    expect(kept).toMatchObject({ status: "kept", parent: head });

    const restored = join(base, "wt", "new");
    git(root, "worktree", "add", "-q", "-b", "lervo/fix-the-build-4d5e6f", restored, head);
    await mkdir(join(restored, ".lervo", "state"), { recursive: true });
    await writeFile(join(restored, ".lervo", "state", "current.json"), "{}\n");
    await restoreRetiredChanges(restored, (kept as { commit: string }).commit);

    // The same changes as when the workspace was removed, still uncommitted; ignored files stay
    // out, and the new worktree's own Lervo state stays.
    expect(status(restored)).toEqual(before.filter((line) => !line.includes(".env")));
    expect(git(restored, "rev-parse", "HEAD")).toBe(head);
    expect(git(restored, "diff", "--cached", "--name-only")).toBe("");
    expect(await readFile(join(restored, "notes", "new.md"), "utf8")).toBe("untracked\n");
    expect(await readFile(join(restored, ".lervo", "state", "current.json"), "utf8")).toBe("{}\n");
    // The kept ref stays for its lifetime.
    expect(git(root, "for-each-ref", "--format=%(refname)", RETIRED_CHANGES_PREFIX)).toBe(
      `${RETIRED_CHANGES_PREFIX}wsp_old`,
    );
  });

  it("tells a missing copy from one that is not a commit or has no parent", async () => {
    const { root } = await repository();
    expect(await readRetiredChanges(root, "wsp_none")).toEqual({ status: "missing" });
    const blob = execFileSync("git", ["-C", root, "hash-object", "-w", "--stdin"], {
      input: "not a commit\n",
      encoding: "utf8",
    }).trim();
    git(root, "update-ref", `${RETIRED_CHANGES_PREFIX}wsp_blob`, blob);
    expect(await readRetiredChanges(root, "wsp_blob")).toEqual({ status: "unreadable" });
    const tree = git(root, "rev-parse", "HEAD^{tree}");
    const orphan = execFileSync("git", ["-C", root, "commit-tree", tree, "-m", "orphan"], {
      encoding: "utf8",
    }).trim();
    git(root, "update-ref", `${RETIRED_CHANGES_PREFIX}wsp_orphan`, orphan);
    expect(await readRetiredChanges(root, "wsp_orphan")).toEqual({ status: "unreadable" });
  });

  it("fails with its own cause when Git cannot put the tree back", async () => {
    const { root } = await repository();
    await expect(restoreRetiredChanges(root, "0".repeat(40))).rejects.toMatchObject({
      code: RetiredChangesNotRestored.code,
    });
  });
});
