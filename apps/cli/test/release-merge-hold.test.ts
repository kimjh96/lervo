// ADR-0712, decision 5: the merge hold reads ADR-0686's first signal from local Git: a release
// bot preparation on the fetched base that no `v*` tag contains.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  readReleaseMergeHold,
  RELEASE_PREPARATION_AUTHOR,
  RELEASE_PREPARATION_SUBJECT,
  RELEASE_TAGS,
  RELEASE_WORKFLOWS,
} from "../src/release-merge-hold.js";

const execute = promisify(execFile);
const target = { remote: "origin", baseBranch: "main" };
const directories: string[] = [];
afterEach(async () =>
  Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))),
);

const person = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@lervo.invalid" };
const bot = {
  GIT_AUTHOR_NAME: RELEASE_PREPARATION_AUTHOR,
  GIT_AUTHOR_EMAIL: "lervo-release[bot]@users.noreply.github.com",
};
const git = (cwd: string, args: string[], env: Record<string, string> = person) =>
  execute("git", ["-C", cwd, ...args], {
    env: {
      ...process.env,
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@lervo.invalid",
      ...env,
    },
  });

async function commit(cwd: string, path: string, text: string, subject: string, env = person) {
  await mkdir(resolve(cwd, path, ".."), { recursive: true });
  await writeFile(resolve(cwd, path), text);
  await git(cwd, ["add", path]);
  await git(cwd, ["commit", "-q", "-m", subject], env);
}

/** A remote and a checkout of it; `tooling` puts a release workflow on the base. */
async function setup(tooling: boolean) {
  const base = await mkdtemp(resolve(tmpdir(), "lervo-release-merge-hold-"));
  directories.push(base);
  const remote = resolve(base, "remote.git");
  const root = resolve(base, "root");
  await execute("git", ["init", "-q", "--bare", "-b", "main", remote]);
  await execute("git", ["init", "-q", "-b", "main", root]);
  await git(root, ["remote", "add", "origin", remote]);
  await commit(root, "README.md", "x\n", "docs: start");
  if (tooling) await commit(root, RELEASE_WORKFLOWS[0], "name: CLI\n", "ci: release tooling");
  await git(root, ["push", "-q", "origin", "main"]);
  await git(root, ["fetch", "-q", "origin"]);
  return { root, remote };
}

/** Merges a preparation into the remote base from a second clone, then fetches it into `root`. */
async function landPreparation(root: string, remote: string, author = bot) {
  const other = resolve(root, "..", `clone-${Date.now()}-${Math.random()}`);
  await execute("git", ["clone", "-q", remote, other]);
  await commit(
    other,
    "apps/cli/package.json",
    `{"v":"${Date.now()}"}\n`,
    RELEASE_PREPARATION_SUBJECT,
    author,
  );
  await git(other, ["push", "-q", "origin", "HEAD:main"]);
  await git(root, ["fetch", "-q", "origin"]);
  return other;
}

describe("release merge hold (ADR-0712)", () => {
  it("holds only between a release merge and its tag", async () => {
    const { root, remote } = await setup(true);
    await expect(readReleaseMergeHold({ root, target })).resolves.toBe("clear");
    const other = await landPreparation(root, remote);
    await expect(readReleaseMergeHold({ root, target })).resolves.toBe("release_in_flight");
    await git(other, ["tag", "-a", "v9.9.9", "-m", "Release", "HEAD"]);
    await git(other, ["push", "-q", "origin", "v9.9.9"]);
    // The tag is read locally (ADR-0700), so it counts once a fetch brings it in.
    await expect(readReleaseMergeHold({ root, target })).resolves.toBe("release_in_flight");
    await git(root, ["fetch", "-q", "origin", `${RELEASE_TAGS}:${RELEASE_TAGS}`]);
    await expect(readReleaseMergeHold({ root, target })).resolves.toBe("clear");
  });

  it("ignores a commit whose author only resembles the release bot's", async () => {
    const { root, remote } = await setup(true);
    await landPreparation(root, remote, { GIT_AUTHOR_NAME: "someone", GIT_AUTHOR_EMAIL: "s@x" });
    await expect(readReleaseMergeHold({ root, target })).resolves.toBe("clear");
  });

  it("holds no merge without the release workflows or without a fetched base", async () => {
    const { root, remote } = await setup(false);
    await landPreparation(root, remote);
    await expect(readReleaseMergeHold({ root, target })).resolves.toBe("clear");
    await expect(
      readReleaseMergeHold({ root, target: { remote: "origin", baseBranch: "absent" } }),
    ).resolves.toBe("clear");
  });

  it("reads a Git failure as unreadable", async () => {
    const { root, remote } = await setup(true);
    await landPreparation(root, remote);
    // A release tag names an object Git does not have, so whether the preparation is tagged is
    // unknown.
    await writeFile(resolve(root, ".git/refs/tags/v1.0.0"), `${"1".repeat(40)}\n`);
    await expect(readReleaseMergeHold({ root, target })).resolves.toBe("release_unreadable");
  });

  it("uses the markers the release tooling writes", async () => {
    const repository = resolve(import.meta.dirname, "../../..");
    const commitScript = await readFile(
      resolve(repository, "scripts/release/lib/release-preparation-commit.sh"),
      "utf8",
    );
    expect(commitScript).toContain(`release_bot_name='${RELEASE_PREPARATION_AUTHOR}'`);
    expect(commitScript).toContain(`release_prepare_subject='${RELEASE_PREPARATION_SUBJECT}'`);
    for (const workflow of RELEASE_WORKFLOWS)
      await expect(readFile(resolve(repository, workflow), "utf8")).resolves.toBeTruthy();
  });
});
