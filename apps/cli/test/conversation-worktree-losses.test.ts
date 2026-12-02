import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { rebuildableIgnoredPath, worktreeLoss } from "../src/conversation-worktree-losses.js";

const roots: string[] = [];
let root = "";
let origin = "";

const git = (cwd: string, ...arguments_: string[]) =>
  execFileSync("git", ["-C", cwd, ...arguments_], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  }).trim();

const commit = (cwd: string, name: string) => {
  execFileSync("sh", ["-c", `echo ${name} > ${name}.txt`], { cwd });
  git(cwd, "add", `${name}.txt`);
  git(cwd, "commit", "-q", "-m", name);
};

/** A worktree on a new `lervo/…` branch from `main`, as a conversation's. */
async function conversation(name: string): Promise<string> {
  const worktree = resolve(root, "..", `wt-${name}`);
  git(root, "worktree", "add", "-q", "-b", `lervo/${name}-abcdef`, worktree, "main");
  return worktree;
}

beforeEach(async () => {
  const base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-sweep-")));
  roots.push(base);
  origin = resolve(base, "origin.git");
  root = resolve(base, "repo");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "init", "-q", "-b", "main", root);
  git(root, "remote", "add", "origin", origin);
  await writeFile(resolve(root, ".gitignore"), "node_modules/\n.env\ncapture/\n");
  git(root, "add", ".gitignore");
  git(root, "commit", "-q", "-m", "base");
  git(root, "push", "-q", "-u", "origin", "main");
});

afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("what removing a conversation's worktree could lose", () => {
  it("is nothing in a clean worktree, with what a build writes again", async () => {
    const worktree = await conversation("clean");
    await mkdir(resolve(worktree, "node_modules/x"), { recursive: true });
    await writeFile(resolve(worktree, "node_modules/x/index.js"), "");
    expect(await worktreeLoss(root, worktree)).toBeNull();
  });

  it("is nothing for commits a branch here holds, and needs no remote to say so", async () => {
    const worktree = await conversation("local");
    git(root, "remote", "remove", "origin");
    commit(worktree, "local");
    git(worktree, "switch", "-q", "-c", "eren/feature");
    commit(worktree, "feature");
    expect(await worktreeLoss(root, worktree)).toBeNull();
  });

  it("is a change or a new file", async () => {
    const worktree = await conversation("busy");
    await writeFile(resolve(worktree, "draft.txt"), "draft");
    expect(await worktreeLoss(root, worktree)).toBe("uncommitted_changes");
  });

  it.each([".env", "capture/frame.png"])(
    "is an ignored file nothing writes again: %s",
    async (name) => {
      const worktree = await conversation("ignored");
      await mkdir(resolve(worktree, "capture"), { recursive: true });
      await writeFile(resolve(worktree, name), "x");
      expect(await worktreeLoss(root, worktree)).toBe("ignored_files");
    },
  );

  it("is what a detached HEAD holds, now or before", async () => {
    const worktree = await conversation("detached");
    git(worktree, "switch", "-q", "--detach");
    commit(worktree, "lost");
    expect(await worktreeLoss(root, worktree)).toBe("reflog_only_commits");
    git(worktree, "switch", "-q", "lervo/detached-abcdef");
    expect(await worktreeLoss(root, worktree)).toBe("reflog_only_commits");
  });

  it("is a commit a hard reset left, or a deleted branch held", async () => {
    const reset = await conversation("reset");
    commit(reset, "dropped");
    git(reset, "reset", "-q", "--hard", "main");
    expect(await worktreeLoss(root, reset)).toBe("reflog_only_commits");
    const deleted = await conversation("deleted");
    git(deleted, "switch", "-q", "-c", "eren/scratch");
    commit(deleted, "scratch");
    git(deleted, "switch", "-q", "lervo/deleted-abcdef");
    git(deleted, "branch", "-q", "-D", "eren/scratch");
    expect(await worktreeLoss(root, deleted)).toBe("reflog_only_commits");
  });

  it("is an operation in progress, and a ref only the worktree has", async () => {
    const worktree = await conversation("operation");
    const merging = resolve(git(worktree, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD");
    await writeFile(merging, "");
    expect(await worktreeLoss(root, worktree)).toBe("operation_in_progress");
    await rm(merging);
    git(worktree, "update-ref", "refs/worktree/kept", "HEAD");
    expect(await worktreeLoss(root, worktree)).toBe("worktree_refs");
  });

  it("is not checked, never nothing, when Git cannot be read", async () => {
    const worktree = await conversation("broken");
    await writeFile(resolve(worktree, ".git"), "gitdir: /nowhere");
    expect(await worktreeLoss(root, worktree)).toBe("not_checked");
    expect(await worktreeLoss(root, resolve(root, "..", "absent"))).toBe("not_checked");
  });

  it("takes local settings that hold only Lervo's claim handler as rebuildable, and any other as the owner's", async () => {
    const worktree = await conversation("settings");
    await mkdir(resolve(root, ".git/info"), { recursive: true });
    await writeFile(resolve(root, ".git/info/exclude"), "/.claude/settings.local.json\n");
    await mkdir(resolve(worktree, ".claude"), { recursive: true });
    const lervo = {
      hooks: {
        PreToolUse: [
          {
            matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash",
            hooks: [
              {
                type: "command",
                command: "lervo terminal hook --provider claude --contract 2 --claim",
                timeout: 60,
              },
            ],
          },
        ],
      },
    };
    const path = resolve(worktree, ".claude/settings.local.json");
    await writeFile(path, JSON.stringify(lervo));
    expect(await worktreeLoss(root, worktree)).toBeNull();
    await writeFile(path, JSON.stringify({ ...lervo, permissions: { allow: ["Bash(ls:*)"] } }));
    expect(await worktreeLoss(root, worktree)).toBe("ignored_files");
  });

  it("judges an ignored file by its own path, never by its top directory", () => {
    for (const path of [
      "node_modules/x/index.js",
      "apps/ade/dist/app.js",
      "src-tauri/gen/schemas/a.json",
      "tsconfig.tsbuildinfo",
      ".lervo/run/resident.pid",
    ])
      expect(rebuildableIgnoredPath(path, false), path).toBe(true);
    for (const path of [".env", "notes/dist", "src-tauri/gen", ".lervo/other/file"])
      expect(rebuildableIgnoredPath(path, false), path).toBe(false);
  });
});
