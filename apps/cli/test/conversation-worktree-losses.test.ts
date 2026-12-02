import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { worktreeLoss } from "../src/conversation-worktree-losses.js";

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
  /** Writes a file of the worktree, with the directories it needs. */
  async function put(worktree: string, path: string, text = "x"): Promise<void> {
    await mkdir(dirname(resolve(worktree, path)), { recursive: true });
    await writeFile(resolve(worktree, path), text);
  }

  /** A package with one source, committed. */
  async function packaged(worktree: string): Promise<void> {
    await put(
      worktree,
      ".gitignore",
      "node_modules/\ndist/\nbuild/\ntarget/\n.env\n*.tsbuildinfo\n.lervo/\n",
    );
    await put(worktree, "pkg/package.json", "{}");
    await put(worktree, "pkg/src/deep/a.ts", "export {};");
    await put(worktree, "crate/Cargo.toml", "[package]");
    git(worktree, "add", ".");
    git(worktree, "commit", "-q", "-m", "package");
  }

  it("is nothing in a clean worktree with only what is known to be written again", async () => {
    const worktree = await conversation("clean");
    await packaged(worktree);
    for (const path of [
      "pkg/node_modules/.modules.yaml",
      "pkg/node_modules/x/index.js",
      "pkg/dist/deep/a.js",
      "pkg/dist/deep/a.d.ts",
      "pkg/dist/deep/a.js.map",
      "pkg/dist/deep/a.d.ts.map",
      ".lervo/state/cache/snapshot.json",
      ".lervo/state/terminal-integration/receipt.json",
      ".lervo/state/workstreams/current.json",
      ".lervo/run/resident.pid",
      ".lervo/data/repository-source-gate.sqlite",
    ])
      await put(worktree, path);
    await put(worktree, "pkg/dist/.tsbuildinfo", '{"version":"5.9.0"}');
    await put(
      worktree,
      "crate/target/CACHEDIR.TAG",
      "Signature: 8a477f597d28d172789f06886806bc55\n",
    );
    await put(worktree, "crate/target/debug/a.o");
    expect(await worktreeLoss(root, worktree)).toBeNull();
  });

  it.each([
    ["a note under a directory named build", "notes/build/mine.md"],
    ["a file of dist with no source", "pkg/dist/mine.js"],
    ["a note in dist beside its sources", "pkg/dist/deep/mine.md"],
    ["a directory named node_modules with no package", "notes/node_modules/mine.md"],
    ["node_modules no installer wrote", "pkg/node_modules/mine.md"],
    ["a target cargo did not write", "crate/target/mine.md"],
    ["a build record that is none", "mine.tsbuildinfo"],
    ["Lervo's data", ".lervo/data/store.sqlite"],
    ["Lervo's state that is not known", ".lervo/state/knowledge/queue.json"],
    ["an environment file", ".env"],
  ])("is %s", async (_what, path) => {
    const worktree = await conversation("unknown");
    await packaged(worktree);
    await put(worktree, path);
    expect(await worktreeLoss(root, worktree)).toBe("ignored_files");
  });

  it.each([
    ["dist", "pkg/dist/other"],
    ["node_modules", "pkg/node_modules/other"],
    ["target", "crate/target/other"],
  ])("is another repository inside %s", async (_what, path) => {
    const worktree = await conversation("nested");
    await packaged(worktree);
    await put(worktree, "pkg/node_modules/.modules.yaml");
    await put(
      worktree,
      "crate/target/CACHEDIR.TAG",
      "Signature: 8a477f597d28d172789f06886806bc55\n",
    );
    const nested = resolve(worktree, path);
    await mkdir(nested, { recursive: true });
    git(nested, "init", "-q");
    commit(nested, "inside");
    expect(await worktreeLoss(root, worktree)).toBe("ignored_files");
  });

  it.each(["--assume-unchanged", "--skip-worktree"])(
    "is a change Git was told not to look at: %s",
    async (flag) => {
      const worktree = await conversation("hidden");
      await packaged(worktree);
      git(worktree, "update-index", flag, "pkg/src/deep/a.ts");
      expect(await worktreeLoss(root, worktree)).toBeNull();
      await put(worktree, "pkg/src/deep/a.ts", "changed");
      expect(git(worktree, "status", "--porcelain")).toBe("");
      expect(await worktreeLoss(root, worktree)).toBe("uncommitted_changes");
    },
  );

  it("is not checked when the repository has submodules", async () => {
    const worktree = await conversation("submodule");
    const head = git(root, "rev-parse", "HEAD");
    git(worktree, "update-index", "--add", "--cacheinfo", `160000,${head},vendor/lib`);
    git(worktree, "commit", "-q", "-m", "submodule");
    await mkdir(resolve(worktree, "vendor/lib"), { recursive: true });
    expect(await worktreeLoss(root, worktree)).toBe("not_checked");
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
});
