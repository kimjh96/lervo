import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { worktreeFacts } from "../src/conversation-sweep-worktree.js";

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

describe("what a conversation's worktree holds", () => {
  it("finds nothing to lose in a clean worktree whose branch the default branch holds", async () => {
    const worktree = await conversation("clean");
    await mkdir(resolve(worktree, "node_modules/x"), { recursive: true });
    await writeFile(resolve(worktree, "node_modules/x/index.js"), "");
    const facts = await worktreeFacts(root, worktree, "lervo/clean-abcdef");
    expect(facts.allInDefaultBranch).toBe(true);
    expect(facts.branches).toEqual(["lervo/clean-abcdef"]);
    expect(facts.worktree).toEqual({
      uncommitted: false,
      unpushed: false,
      reflogOnly: false,
      operationInProgress: false,
      worktreeRefs: false,
      unrebuildableIgnored: 0,
    });
  });

  it("finds changes, local-only commits, and ignored files that cannot be rebuilt", async () => {
    const worktree = await conversation("busy");
    commit(worktree, "local");
    await writeFile(resolve(worktree, "draft.txt"), "draft");
    await writeFile(resolve(worktree, ".env"), "SECRET=1");
    await mkdir(resolve(worktree, "capture"), { recursive: true });
    await writeFile(resolve(worktree, "capture/frame.png"), "");
    const facts = await worktreeFacts(root, worktree, "lervo/busy-abcdef");
    expect(facts.allInDefaultBranch).toBe(false);
    expect(facts.worktree.uncommitted).toBe(true);
    expect(facts.worktree.unpushed).toBe(true);
    expect(facts.worktree.unrebuildableIgnored).toBe(2);
  });

  it("counts a pushed branch as recoverable, and finds a pull request branch checked out in the worktree", async () => {
    const worktree = await conversation("pushed");
    git(worktree, "switch", "-q", "-c", "eren/feature");
    commit(worktree, "feature");
    git(worktree, "push", "-q", "-u", "origin", "eren/feature");
    const facts = await worktreeFacts(root, worktree, "lervo/pushed-abcdef");
    expect(facts.branches.sort()).toEqual(["eren/feature", "lervo/pushed-abcdef"]);
    expect(facts.worktree.unpushed).toBe(false);
    expect(facts.allInDefaultBranch).toBe(false);
  });

  it("finds commits only a detached HEAD's reflog reaches, an operation in progress, and worktree refs", async () => {
    const worktree = await conversation("detached");
    git(worktree, "switch", "-q", "--detach");
    commit(worktree, "lost");
    git(worktree, "switch", "-q", "lervo/detached-abcdef");
    git(worktree, "update-ref", "refs/worktree/kept", "HEAD");
    await writeFile(resolve(git(worktree, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD"), "");
    const facts = await worktreeFacts(root, worktree, "lervo/detached-abcdef");
    expect(facts.worktree.reflogOnly).toBe(true);
    expect(facts.worktree.worktreeRefs).toBe(true);
    expect(facts.worktree.operationInProgress).toBe(true);
  });

  it("takes local settings that hold only Lervo's claim handler as rebuildable, and any other as the owner's", async () => {
    const worktree = await conversation("settings");
    await writeFile(resolve(git(worktree, "rev-parse", "--git-path", "info/exclude")), "");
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
    expect((await worktreeFacts(root, worktree, "lervo/settings-abcdef")).worktree).toMatchObject({
      unrebuildableIgnored: 0,
    });
    await writeFile(path, JSON.stringify({ ...lervo, permissions: { allow: ["Bash(ls:*)"] } }));
    expect((await worktreeFacts(root, worktree, "lervo/settings-abcdef")).worktree).toMatchObject({
      unrebuildableIgnored: 1,
    });
  });

  it("finds a commit a hard reset left that no branch or remote holds", async () => {
    const worktree = await conversation("reset");
    commit(worktree, "dropped");
    git(worktree, "reset", "-q", "--hard", "main");
    const facts = await worktreeFacts(root, worktree, "lervo/reset-abcdef");
    expect(facts.worktree.unpushed).toBe(false);
    expect(facts.worktree.reflogOnly).toBe(true);
  });

  it("finds the tip of a branch the worktree had checked out and that was deleted since", async () => {
    const worktree = await conversation("deleted");
    git(worktree, "switch", "-q", "-c", "eren/scratch");
    commit(worktree, "scratch");
    git(worktree, "switch", "-q", "lervo/deleted-abcdef");
    git(worktree, "branch", "-q", "-D", "eren/scratch");
    const facts = await worktreeFacts(root, worktree, "lervo/deleted-abcdef");
    expect(facts.branches).toEqual(["lervo/deleted-abcdef"]);
    expect(facts.worktree.reflogOnly).toBe(true);
  });
});
