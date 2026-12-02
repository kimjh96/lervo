import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bringsNewWork, commitNamed, committedSince } from "../src/work-commits.js";

const execute = promisify(execFile);
let root = "";
const git = async (...args: string[]) =>
  (
    await execute("git", [
      "-C",
      root,
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@lervo.invalid",
      ...args,
    ])
  ).stdout.trim();

async function commit(text: string, message = text): Promise<string> {
  await writeFile(resolve(root, "file.txt"), text);
  await git("add", ".");
  await git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-work-commits-")));
  await git("init", "-q", "-b", "main");
  await commit("start");
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("a commit named to lervo work (ADR-0700)", () => {
  it("is found by a short name or a branch, and only when it exists", async () => {
    const first = await commit("one");
    expect(await commitNamed(root, first.slice(0, 9))).toBe(first);
    expect(await commitNamed(root, "main")).toBe(first);
    expect(await commitNamed(root, "f".repeat(40))).toBeNull();
    expect(await commitNamed(root, "not-a-commit")).toBeNull();
    expect(await commitNamed(root, "--all")).toBeNull();
    expect(await commitNamed(root, `${first}:file.txt`)).toBeNull();
  });

  it("is new work when it changes files nobody was given before", async () => {
    const first = await commit("one");
    const second = await commit("two");
    expect(await bringsNewWork(root, first, [])).toBe(true);
    expect(await bringsNewWork(root, second, [first])).toBe(true);
  });

  it("is not new when it was given before, is older than what was given, or holds the same files", async () => {
    const first = await commit("one");
    const second = await commit("two");
    expect(await bringsNewWork(root, second, [first, second])).toBe(false);
    expect(await bringsNewWork(root, first, [second])).toBe(false);
    // A commit on another branch, given back and forth.
    await git("switch", "-q", "-c", "other", first);
    const elsewhere = await commit("elsewhere");
    expect(await bringsNewWork(root, elsewhere, [second])).toBe(true);
    expect(await bringsNewWork(root, second, [second, elsewhere])).toBe(false);
    // Only the message or the time changed, or a change was made and taken back.
    await git("commit", "-q", "--amend", "-m", "reworded");
    expect(await bringsNewWork(root, await git("rev-parse", "HEAD"), [elsewhere])).toBe(false);
    await commit("changed");
    const back = await commit("elsewhere", "back");
    expect(await bringsNewWork(root, back, [elsewhere])).toBe(false);
  });

  it("is not new when it is empty, a merge, or gone", async () => {
    const first = await commit("one");
    await git("commit", "-q", "--allow-empty", "-m", "empty");
    expect(await bringsNewWork(root, await git("rev-parse", "HEAD"), [])).toBe(false);
    await git("switch", "-q", "-c", "side", first);
    await writeFile(resolve(root, "side.txt"), "side");
    await git("add", ".");
    await git("commit", "-q", "-m", "side");
    await git("switch", "-q", "main");
    await git("merge", "-q", "--no-ff", "-m", "merge", "side");
    expect(await bringsNewWork(root, await git("rev-parse", "HEAD"), [])).toBe(false);
    expect(await bringsNewWork(root, "f".repeat(40), [])).toBe(false);
  });
});

describe("whether a worktree made a commit of its own (ADR-0700)", () => {
  // The reflog keeps whole seconds.
  const before = () => Date.now() - 2000;
  const later = () => Date.now() + 2000;

  it("counts a commit that changes files, made here since then", async () => {
    await commit("one");
    expect(await committedSince(root, before())).toBe(true);
    expect(await committedSince(root, later())).toBe(false);
  });

  it("does not count a commit whose message alone was changed", async () => {
    const first = await commit("one");
    await git("reflog", "expire", "--expire=all", "HEAD");
    await git("commit", "-q", "--amend", "-m", "reworded");
    expect(await git("rev-parse", "HEAD")).not.toBe(first);
    expect(await committedSince(root, before())).toBe(false);
    await writeFile(resolve(root, "file.txt"), "two");
    await git("add", ".");
    await git("commit", "-q", "--amend", "-m", "reworded");
    expect(await committedSince(root, before())).toBe(true);
  });

  it("does not count an empty commit, a merge, a checkout, or another worktree's commit", async () => {
    const empty = await mkdtemp(resolve(tmpdir(), "lervo-work-commits-linked-"));
    await rm(empty, { recursive: true });
    await git("worktree", "add", "-q", "-b", "linked", empty);
    try {
      await execute("git", ["-C", empty, "reflog", "expire", "--expire=all", "HEAD"]);
      expect(await committedSince(empty, before())).toBe(false);
      await execute("git", [
        "-C",
        empty,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "empty",
      ]);
      await commit("elsewhere");
      await execute("git", [
        "-C",
        empty,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        "merge",
        "-q",
        "-m",
        "merge",
        "main",
      ]);
      expect(await committedSince(empty, before())).toBe(false);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});
