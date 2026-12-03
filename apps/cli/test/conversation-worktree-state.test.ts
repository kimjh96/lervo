import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { worktreeState } from "../src/conversation-worktree-state.js";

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

const REMOVE = { kind: "remove", carry: [], commits: [] };
const carrying = (...carry: string[]) => ({ ...REMOVE, carry });
const keeping = (...commits: string[]) => ({ ...REMOVE, commits });
const leave = (reason: string) => ({ kind: "leave", reason });
const open = (reason: string) => ({ kind: "open", reason });

/** Writes a file of the worktree, with the directories it needs. */
async function put(worktree: string, path: string, text = "x"): Promise<void> {
  await mkdir(dirname(resolve(worktree, path)), { recursive: true });
  await writeFile(resolve(worktree, path), text);
}

const TAG = "Signature: 8a477f597d28d172789f06886806bc55\n";

/** A package with one source, committed. */
async function packaged(worktree: string): Promise<void> {
  const ignored = [
    "node_modules/",
    "dist/",
    "build/",
    "target/",
    ".env",
    "*.tsbuildinfo",
    ".lervo/",
  ];
  await put(worktree, ".gitignore", `${ignored.join("\n")}\n`);
  await put(worktree, "pkg/package.json", "{}");
  await put(worktree, "pkg/src/a.ts", "export {};");
  git(worktree, "add", ".");
  git(worktree, "commit", "-q", "-m", "package");
}

/** Local settings that hold only Lervo's claim handler, as a workspace start writes them. */
const CLAIM_HANDLER = {
  hooks: {
    PreToolUse: [
      {
        matcher: "Edit|Write",
        hooks: [
          {
            type: "command",
            command: "node '/hooks/launcher.mjs' --provider claude --contract 2 --claim",
            timeout: 60,
          },
        ],
      },
    ],
  },
};

/**
 * A pnpm workspace with a package, installed: pnpm marks the root's `node_modules` and keeps the
 * lockfile it installed from there, naming each package it installed for, or none when null.
 */
async function workspace(name: string, importers: readonly string[] | null): Promise<string> {
  const worktree = await conversation(name);
  await packaged(worktree);
  await put(worktree, "package.json", "{}");
  await put(worktree, "pnpm-workspace.yaml", "packages:\n  - pkg\n");
  git(worktree, "add", ".");
  git(worktree, "commit", "-q", "-m", "workspace");
  await put(worktree, "node_modules/.modules.yaml", "layoutVersion: 5\n");
  if (importers !== null) {
    const listed = importers.map((importer) => `  ${importer}:\n    dependencies: {}\n`);
    const lock = `lockfileVersion: '9.0'\n\nimporters:\n\n${listed.join("\n")}\npackages: {}\n`;
    await put(worktree, "node_modules/.pnpm/lock.yaml", lock);
  }
  return worktree;
}

describe("what happens to a finished conversation's worktree (ADR-0700)", () => {
  it("goes when Git holds everything, or a tool marked the rest as its own", async () => {
    const worktree = await conversation("clean");
    await packaged(worktree);
    for (const path of ["pkg/node_modules/.modules.yaml", "pkg/node_modules/x/index.js"])
      await put(worktree, path);
    await put(worktree, "target/CACHEDIR.TAG", TAG);
    await put(worktree, "target/debug/a.o");
    expect(await worktreeState(worktree)).toEqual(REMOVE);
  });

  it("goes with commits only a local branch holds, and asks no remote", async () => {
    const worktree = await conversation("local");
    git(root, "remote", "remove", "origin");
    commit(worktree, "local");
    git(worktree, "switch", "-q", "-c", "eren/feature");
    commit(worktree, "feature");
    expect(await worktreeState(worktree)).toEqual(REMOVE);
  });

  it("stays open with a change, a new file, or an operation in progress", async () => {
    const worktree = await conversation("busy");
    await put(worktree, "draft.txt");
    expect(await worktreeState(worktree)).toEqual(open("uncommitted_changes"));
    await rm(resolve(worktree, "draft.txt"));
    const merging = resolve(git(worktree, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD");
    await writeFile(merging, "");
    expect(await worktreeState(worktree)).toEqual(open("operation_in_progress"));
  });

  it("stays open when Git cannot be read", async () => {
    const worktree = await conversation("broken");
    await writeFile(resolve(worktree, ".git"), "gitdir: /nowhere");
    expect(await worktreeState(worktree)).toEqual(open("not_checked"));
    expect(await worktreeState(resolve(root, "..", "absent"))).toEqual(open("not_checked"));
  });

  it.each([
    ["a note under a directory named build", "notes/build/mine.md"],
    ["anything under dist, whatever made it", "pkg/dist/a.js"],
    ["a build record", "pkg/pkg.tsbuildinfo"],
    ["a directory named node_modules with no package", "notes/node_modules/mine.md"],
    ["node_modules no installer wrote", "pkg/node_modules/mine.md"],
    ["a target nothing marked", "target/mine.md"],
    ["something else under Lervo's directory", ".lervo/notes.md"],
    ["an environment file", ".env"],
  ])("is left for %s", async (_what, path) => {
    const worktree = await conversation("unknown");
    await packaged(worktree);
    await put(worktree, path);
    expect(await worktreeState(worktree)).toEqual(leave("ignored_files"));
  });

  it("is left for a node_modules with an installer's mark but no package beside it", async () => {
    const worktree = await conversation("copied");
    await packaged(worktree);
    // With a tracked file beside it, Git lists the directory itself.
    await put(worktree, "notes/keep.md");
    git(worktree, "add", ".");
    git(worktree, "commit", "-q", "-m", "notes");
    await put(worktree, "notes/node_modules/.modules.yaml");
    expect(await worktreeState(worktree)).toEqual(leave("ignored_files"));
  });

  it("is left when what a tool marked cannot be looked into", async () => {
    const worktree = await conversation("closed");
    await packaged(worktree);
    await put(worktree, "pkg/node_modules/.modules.yaml");
    await put(worktree, "pkg/node_modules/locked/index.js");
    const locked = resolve(worktree, "pkg/node_modules/locked");
    await chmod(locked, 0o000);
    try {
      expect(await worktreeState(worktree)).toEqual(leave("not_checked"));
    } finally {
      await chmod(locked, 0o700);
    }
  });

  it("is left for a mark that is not the tool's", async () => {
    const worktree = await conversation("forged");
    await packaged(worktree);
    await put(worktree, "target/CACHEDIR.TAG", "my notes");
    expect(await worktreeState(worktree)).toEqual(leave("ignored_files"));
  });

  it.each(["dist", "pkg/node_modules", "target"])(
    "is left for another repository inside %s",
    async (directory) => {
      const worktree = await conversation("nested");
      await packaged(worktree);
      await put(worktree, "pkg/node_modules/.modules.yaml");
      await put(worktree, "target/CACHEDIR.TAG", TAG);
      const nested = resolve(worktree, directory, "other");
      await mkdir(nested, { recursive: true });
      git(nested, "init", "-q");
      commit(nested, "inside");
      expect(await worktreeState(worktree)).toEqual(leave("ignored_files"));
    },
  );

  it.each(["--assume-unchanged", "--skip-worktree"])(
    "is left for a change Git was told not to look at: %s",
    async (flag) => {
      const worktree = await conversation("hidden");
      await packaged(worktree);
      git(worktree, "update-index", flag, "pkg/src/a.ts");
      expect(await worktreeState(worktree)).toEqual(REMOVE);
      await put(worktree, "pkg/src/a.ts", "changed");
      expect(git(worktree, "status", "--porcelain")).toBe("");
      expect(await worktreeState(worktree)).toEqual(leave("hidden_changes"));
    },
  );

  it("is left for submodules, which are not looked into", async () => {
    const worktree = await conversation("submodule");
    const head = git(root, "rev-parse", "HEAD");
    git(worktree, "update-index", "--add", "--cacheinfo", `160000,${head},vendor/lib`);
    git(worktree, "commit", "-q", "-m", "submodule");
    await mkdir(resolve(worktree, "vendor/lib"), { recursive: true });
    expect(await worktreeState(worktree)).toEqual(leave("not_checked"));
  });

  it("carries Lervo's own files out first, so they never keep it", async () => {
    const worktree = await conversation("lervo");
    await packaged(worktree);
    await put(worktree, ".lervo/project.yaml", "schemaVersion: 1\n");
    await put(worktree, ".lervo/.gitignore", "data/\nstate/\n");
    git(worktree, "add", "-f", ".lervo/project.yaml", ".lervo/.gitignore");
    git(worktree, "commit", "-q", "-m", "project");
    expect(await worktreeState(worktree)).toEqual(REMOVE);
    await put(worktree, ".lervo/state/workstreams/current.json", "{}");
    await put(worktree, ".lervo/data/events.sqlite");
    const exclude = resolve(git(worktree, "rev-parse", "--git-common-dir"), "info/exclude");
    await put(worktree, exclude, "/.claude/settings.local.json\n");
    await put(worktree, ".claude/settings.local.json", JSON.stringify(CLAIM_HANDLER));
    expect(await worktreeState(worktree)).toEqual(
      carrying(".claude/settings.local.json", ".lervo/data", ".lervo/state"),
    );
  });

  it("carries a Lervo directory Git ignores whole only when it holds nothing else", async () => {
    const worktree = await conversation("ignored-lervo");
    await packaged(worktree);
    await put(worktree, ".lervo/state/cache/snapshot.json");
    expect(await worktreeState(worktree)).toEqual(carrying(".lervo/state"));
    await put(worktree, ".lervo/data/events.sqlite");
    expect(await worktreeState(worktree)).toEqual(carrying(".lervo/data", ".lervo/state"));
  });

  it("carries out a package's untagged dist in a close again, once the default branch holds it", async () => {
    const worktree = await conversation("rebuilt");
    await packaged(worktree);
    await put(worktree, "pkg/dist/a.js");
    const again = { buildOutput: true };
    // Its commit is only on the conversation's branch: the dist may be the only build of it.
    expect(await worktreeState(worktree, again)).toEqual(leave("ignored_files"));
    git(root, "merge", "-q", "--ff-only", "lervo/rebuilt-abcdef");
    expect(await worktreeState(worktree, again)).toEqual(carrying("pkg/dist"));
    // A first close leaves it, and so does a dist beside no package or with a repository in it.
    expect(await worktreeState(worktree)).toEqual(leave("ignored_files"));
    await put(worktree, "notes/keep.md");
    git(worktree, "add", "notes/keep.md");
    git(worktree, "commit", "-q", "-m", "notes");
    git(root, "merge", "-q", "--ff-only", "lervo/rebuilt-abcdef");
    await put(worktree, "notes/dist/a.js");
    expect(await worktreeState(worktree, again)).toEqual(leave("ignored_files"));
    await rm(resolve(worktree, "notes/dist"), { recursive: true });
    await put(worktree, "pkg/dist/inner/.git/HEAD");
    expect(await worktreeState(worktree, again)).toEqual(leave("ignored_files"));
  });

  it("is left for local settings that hold anything of the user's", async () => {
    const worktree = await conversation("settings");
    await packaged(worktree);
    const exclude = resolve(git(worktree, "rev-parse", "--git-common-dir"), "info/exclude");
    await put(worktree, exclude, "/.claude/settings.local.json\n");
    const permissions = { ...CLAIM_HANDLER, permissions: { allow: ["Bash(ls)"] } };
    await put(worktree, ".claude/settings.local.json", JSON.stringify(permissions));
    expect(await worktreeState(worktree)).toEqual(leave("ignored_files"));
  });

  it("goes with the node_modules pnpm installed for each package of its workspace", async () => {
    const worktree = await workspace("pnpm", [".", "pkg"]);
    await put(worktree, "pkg/node_modules/x/index.js");
    expect(await worktreeState(worktree)).toEqual(REMOVE);
  });

  it.each([
    ["the lockfile pnpm installed from does not name the package", [".", "other"]],
    ["pnpm left no lockfile of what it installed", null],
  ])("is left for a package's node_modules when %s", async (_what, importers) => {
    const worktree = await workspace("pnpm-other", importers);
    await put(worktree, "pkg/node_modules/x/index.js");
    expect(await worktreeState(worktree)).toEqual(leave("ignored_files"));
  });

  it("goes with each commit no branch holds, now or before, for its close to keep", async () => {
    const detached = await conversation("detached");
    git(detached, "switch", "-q", "--detach");
    commit(detached, "lost");
    const lost = git(detached, "rev-parse", "HEAD");
    expect(await worktreeState(detached)).toEqual(keeping(lost));
    git(detached, "switch", "-q", "lervo/detached-abcdef");
    expect(await worktreeState(detached)).toEqual(keeping(lost));
    const reset = await conversation("reset");
    commit(reset, "dropped");
    const dropped = git(reset, "rev-parse", "HEAD");
    git(reset, "reset", "-q", "--hard", "main");
    expect(await worktreeState(reset)).toEqual(keeping(dropped));
    const deleted = await conversation("deleted");
    git(deleted, "switch", "-q", "-c", "eren/scratch");
    commit(deleted, "scratch");
    const scratch = git(deleted, "rev-parse", "HEAD");
    git(deleted, "switch", "-q", "lervo/deleted-abcdef");
    git(deleted, "branch", "-q", "-D", "eren/scratch");
    expect(await worktreeState(deleted)).toEqual(keeping(scratch));
  });

  it("is left when more commits than its close keeps are only in the reflog", async () => {
    const worktree = await conversation("many");
    for (let index = 0; index <= 64; index += 1) {
      commit(worktree, `draft-${index}`);
      git(worktree, "reset", "-q", "--hard", "main");
    }
    expect(await worktreeState(worktree)).toEqual(leave("reflog_only_commits"));
  }, 60_000);

  it("is left for a ref only the worktree has", async () => {
    const worktree = await conversation("refs");
    git(worktree, "update-ref", "refs/worktree/kept", "HEAD");
    expect(await worktreeState(worktree)).toEqual(leave("worktree_refs"));
  });
});
