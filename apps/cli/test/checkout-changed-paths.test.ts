import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { repositoryCoordinateDigest } from "@lervo/project-storage";

import { listCheckoutChangedPaths } from "../src/checkout-changed-paths.js";

const execute = promisify(execFile);
const roots: string[] = [];

async function git(root: string, ...arguments_: string[]): Promise<string> {
  const { stdout } = await execute("git", ["-C", root, ...arguments_]);
  return stdout.trim();
}

async function repository(): Promise<{ root: string; base: string }> {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-changed-paths-")));
  roots.push(root);
  await git(root, "init", "-q", "--initial-branch", "main");
  await git(root, "config", "user.email", "lervo-test@example.invalid");
  await git(root, "config", "user.name", "Lervo Test");
  await writeFile(resolve(root, "README.md"), "app\n");
  await writeFile(resolve(root, ".gitignore"), "*.log\n");
  await git(root, "add", "-A");
  await git(root, "commit", "-q", "-m", "base");
  return { root, base: await git(root, "rev-parse", "HEAD") };
}

const changed = (root: string, base: string, milliseconds = 10_000) =>
  listCheckoutChangedPaths(root, {
    baseCommit: base,
    integrationTargetDigest: repositoryCoordinateDigest("refs/heads/main"),
    deadline: performance.now() + milliseconds,
  });

/**
 * Runs `operation` with a `git` on `PATH` that runs `script` before the real Git, as a loaded
 * host's slow or failing Git would.
 */
async function withGitWrapper<T>(script: string, operation: () => Promise<T>): Promise<T> {
  const { stdout } = await execute("sh", ["-c", "command -v git"]);
  const directory = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-git-wrapper-")));
  roots.push(directory);
  const wrapper = resolve(directory, "git");
  await writeFile(wrapper, `#!/bin/sh\n${script}\nexec ${stdout.trim()} "$@"\n`);
  await chmod(wrapper, 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${directory}:${path ?? ""}`;
  try {
    return await operation();
  } finally {
    process.env.PATH = path;
  }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("a checkout's changed paths", () => {
  it("record a new file in a new untracked directory as the file", async () => {
    const { root, base } = await repository();
    await mkdir(resolve(root, "notes/deep"), { recursive: true });
    await writeFile(resolve(root, "notes/canary.md"), "canary\n");
    await writeFile(resolve(root, "notes/deep/more.md"), "more\n");
    await writeFile(resolve(root, "notes/debug.log"), "ignored\n");
    await mkdir(resolve(root, "empty"));
    await writeFile(resolve(root, "README.md"), "changed\n");
    expect(await changed(root, base)).toEqual({
      paths: ["README.md", "notes/canary.md", "notes/deep/more.md"],
      uncommittedPaths: ["README.md", "notes/canary.md", "notes/deep/more.md"],
      measuredFrom: base,
    });
  });

  it("tells committed paths from uncommitted ones, which alone hold (ADR-0679)", async () => {
    const { root, base } = await repository();
    // The conversation commits on its own branch, so main stays where its branch last met it.
    await git(root, "checkout", "-q", "-b", "conversation");
    await writeFile(resolve(root, "README.md"), "committed\n");
    await writeFile(resolve(root, "reverted.md"), "committed\n");
    await git(root, "add", "-A");
    await git(root, "commit", "-q", "-m", "work");
    // Staged, unstaged, and untracked bytes are uncommitted; so is a committed file edited back.
    await writeFile(resolve(root, "staged.md"), "staged\n");
    await git(root, "add", "staged.md");
    await writeFile(resolve(root, "reverted.md"), "edited\n");
    await writeFile(resolve(root, "new.md"), "new\n");
    expect(await changed(root, base)).toEqual({
      paths: ["README.md", "new.md", "reverted.md", "staged.md"],
      uncommittedPaths: ["new.md", "reverted.md", "staged.md"],
      measuredFrom: base,
    });
  });

  it("lists whole untracked directories past the file bound", async () => {
    const { root, base } = await repository();
    await mkdir(resolve(root, "bulk"));
    for (let start = 0; start <= 10_000; start += 500)
      await Promise.all(
        Array.from({ length: Math.min(500, 10_001 - start) }, (_, index) =>
          writeFile(resolve(root, `bulk/${start + index}.txt`), ""),
        ),
      );
    await writeFile(resolve(root, "single.md"), "one\n");
    expect((await changed(root, base))?.paths).toEqual(["bulk", "single.md"]);
  }, 60_000);

  it("lists a checkout whose Git calls each take longer than 2 seconds", async () => {
    const { root, base } = await repository();
    await writeFile(resolve(root, "README.md"), "changed\n");
    await writeFile(resolve(root, "new.md"), "new\n");
    expect(await withGitWrapper("sleep 2.2", () => changed(root, base))).toEqual({
      paths: ["README.md", "new.md"],
      uncommittedPaths: ["README.md", "new.md"],
      measuredFrom: base,
    });
  }, 30_000);

  it("runs a Git call that failed once again", async () => {
    const { root, base } = await repository();
    await writeFile(resolve(root, "README.md"), "changed\n");
    const marker = resolve(root, "..", `${root.split("/").pop()!}-failed-once`);
    roots.push(marker);
    const failDiffOnce = `case "$*" in *" diff "*) [ -e "${marker}" ] || { : > "${marker}"; exit 1; } ;; esac`;
    expect((await withGitWrapper(failDiffOnce, () => changed(root, base)))?.paths).toEqual([
      "README.md",
    ]);
  });

  it("is unavailable once the deadline has passed", async () => {
    const { root, base } = await repository();
    expect(await changed(root, base, -1)).toBeNull();
    expect(await withGitWrapper("sleep 1", () => changed(root, base, 500))).toBeNull();
  });
});
