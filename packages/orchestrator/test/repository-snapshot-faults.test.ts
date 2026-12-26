import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readRepositoryFile } from "@lervo/context";

import { createCachedRepositorySnapshotCapture } from "../src/repository-snapshot-cache.js";
import { runSnapshotGit } from "../src/repository-snapshot-git-run.js";
import { repositorySnapshotGitHead } from "../src/repository-snapshot-git.js";
import { defaultRepositorySnapshotPolicy } from "../src/repository-snapshot-policy.js";

// ADR-1008: many failures share one snapshot code, so each names the place it happened in.
vi.mock("../src/repository-snapshot-git-run.js", async (original) => {
  const real = await original<typeof import("../src/repository-snapshot-git-run.js")>();
  return { ...real, runSnapshotGit: vi.fn(real.runSnapshotGit) };
});

const roots: string[] = [];
let root: string;
const directory = async () => {
  const created = await mkdtemp(resolve(tmpdir(), "lervo-snapshot-fault-"));
  roots.push(created);
  return created;
};
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: root });
const commit = () => git("commit", "--quiet", "--no-gpg-sign", "--allow-empty", "-m", "a");

beforeEach(async () => {
  root = await directory();
  git("init", "--quiet", "-b", "main");
  await writeFile(resolve(root, "a.txt"), "a\n");
  await mkdir(resolve(root, "folder"));
  commit();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

/** Captures `root`, running `meanwhile` while the one file is being read. */
const capture = (meanwhile: () => unknown = () => undefined, at = root) =>
  createCachedRepositorySnapshotCapture({
    readFile: async (from, path) => {
      const bytes = await readRepositoryFile(from, path);
      await meanwhile();
      return bytes;
    },
  })(at);

const SHARED = "repository_snapshot_failed";
const IGNORED = "git_ignored_paths_unavailable";

it.each<[string, string, () => Promise<unknown>]>([
  [
    "file_unreadable.EACCES",
    SHARED,
    async () => {
      await chmod(resolve(root, "a.txt"), 0);
      return capture();
    },
  ],
  [
    "directory_unreadable.EACCES",
    SHARED,
    async () => {
      await chmod(resolve(root, "folder"), 0);
      return capture();
    },
  ],
  ["file_changed", SHARED, () => capture(() => writeFile(resolve(root, "a.txt"), "longer\n"))],
  ["git_head_changed", SHARED, () => capture(commit)],
  [
    "root_unsafe",
    SHARED,
    async () => {
      const link = resolve(await directory(), "link");
      await symlink(root, link);
      return capture(undefined, link);
    },
  ],
  [
    "policy_invalid",
    SHARED,
    () =>
      createCachedRepositorySnapshotCapture()(root, {
        ...defaultRepositorySnapshotPolicy,
        maxEntries: 0,
      }),
  ],
  [
    "git_head_unreadable",
    SHARED,
    async () => {
      await writeFile(resolve(root, ".git", "refs", "heads", "main"), "garbage\n");
      return capture();
    },
  ],
  [
    "git_repository_unreadable",
    SHARED,
    async () => {
      await writeFile(resolve(root, ".git", "HEAD"), "garbage\n");
      return capture();
    },
  ],
  [
    "git_ignored_git_failed",
    IGNORED,
    async () => {
      const broken = await directory();
      await writeFile(resolve(broken, ".git"), "gitdir: missing-directory\n");
      return capture(undefined, broken);
    },
  ],
  [
    "git_ignored_unstartable.ENOENT",
    IGNORED,
    async () => {
      vi.stubEnv("PATH", await directory());
      return capture();
    },
  ],
])("names the place of a failed capture: %s", async (fault, code, scene) => {
  await expect(scene()).rejects.toMatchObject({ name: "RepositorySnapshotError", code, fault });
});

it("names each way Git gives no HEAD", async () => {
  // A loose ref this reader cannot parse leaves the answer to Git.
  await writeFile(resolve(root, ".git", "refs", "heads", "main"), "garbage\n");
  const answers: [string, () => Promise<string>][] = [
    ["git_head_timed_out", () => Promise.reject({ killed: true, code: null, signal: "SIGTERM" })],
    ["git_head_unanswered.SIGKILL", () => Promise.reject({ code: null, signal: "SIGKILL" })],
    ["git_head_unanswered.ENOENT", () => Promise.reject({ code: "ENOENT" })],
    ["git_head_unanswered", () => Promise.reject(new Error("private words"))],
    ["git_head_not_a_commit", () => Promise.resolve("no commit")],
  ];
  for (const [fault, answer] of answers) {
    vi.mocked(runSnapshotGit).mockImplementationOnce(answer);
    await expect(repositorySnapshotGitHead(root)).rejects.toMatchObject({ code: SHARED, fault });
  }
});

it("names no place for a deadline, which its code already says", async () => {
  const late = { ...defaultRepositorySnapshotPolicy, deadlineMs: performance.now() - 1 };
  const error = await createCachedRepositorySnapshotCapture()(root, late).catch((thrown) => thrown);
  expect(error).toMatchObject({ code: "repository_snapshot_deadline_exceeded" });
  expect(error.fault).toBeUndefined();
});
