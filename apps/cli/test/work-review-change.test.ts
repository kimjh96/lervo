// ADR-0890: the change a reviewed commit makes, read from a real repository.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { changedFileLines, readReviewedChange } from "../src/work-review-change.js";
import { GitRunError } from "../src/workspace-base-git.js";

/** The Git subcommand to stop, as a time limit does: no exit code, so no answer. */
const stopped = vi.hoisted(() => ({ command: null as string | null }));
vi.mock("../src/workspace-base-git.js", async (original) => {
  const git = await original<typeof import("../src/workspace-base-git.js")>();
  return {
    ...git,
    runGit: (...call: Parameters<typeof git.runGit>) =>
      call[1][0] === stopped.command
        ? Promise.reject(new git.GitRunError(null, "git was stopped"))
        : git.runGit(...call),
  };
});

const execute = promisify(execFile);
let root = "";

const git = async (...args: string[]) => {
  const who = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
  return (await execute("git", ["-C", root, ...who, ...args])).stdout.trim();
};

async function commit(file: string, text: string): Promise<string> {
  await mkdir(dirname(resolve(root, file)), { recursive: true });
  await writeFile(resolve(root, file), text);
  await git("add", ".");
  await git("commit", "-q", "-m", file);
  return git("rev-parse", "HEAD");
}

const land = async (branch: string) => {
  await git("switch", "-q", "main");
  await git("merge", "-q", "--no-ff", "-m", `land ${branch}`, branch);
  return git("rev-parse", "HEAD");
};

const pathsOf = async (at: string) => [...(await readReviewedChange(root, at)).paths].sort();

beforeEach(async () => {
  root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-review-change-")));
  await git("init", "-q", "-b", "main");
  await commit("base.txt", "one\ntwo\n");
});
afterEach(async () => {
  stopped.command = null;
  await rm(root, { recursive: true, force: true });
});

describe("what a reviewed commit changes", () => {
  it("is everything since it left the default branch, not what that branch added since", async () => {
    await git("switch", "-q", "-c", "own");
    await commit("a.txt", "a\n");
    const head = await commit("b.txt", "b\n");
    await git("switch", "-q", "main");
    await commit("elsewhere.txt", "x\n");
    expect(await pathsOf(head)).toEqual(["a.txt", "b.txt"]);
  });

  it("leaves out what merging the default branch into it brought", async () => {
    await git("switch", "-q", "-c", "own");
    await commit("a.txt", "a\n");
    await git("switch", "-q", "main");
    await commit("elsewhere.txt", "x\n");
    await git("switch", "-q", "own");
    await git("merge", "-q", "--no-edit", "main");
    expect(await pathsOf(await git("rev-parse", "HEAD"))).toEqual(["a.txt"]);
  });

  it("stays the same change once a merge landed it, and after later merges", async () => {
    await git("switch", "-q", "-c", "own");
    const first = await commit("a.txt", "a\n");
    const head = await commit("b.txt", "b\n");
    const merge = await land("own");
    await git("switch", "-q", "-c", "next");
    await commit("c.txt", "c\n");
    await land("next");
    expect(await pathsOf(head)).toEqual(["a.txt", "b.txt"]);
    expect(await pathsOf(first)).toEqual(["a.txt"]);
    expect(await pathsOf(merge)).toEqual(["a.txt", "b.txt"]);
  });

  it("is a commit's own step on the default branch's line, and the whole tree for the first", async () => {
    const first = await git("rev-parse", "HEAD");
    const second = await commit("a.txt", "a\n");
    await commit("b.txt", "b\n");
    expect(await pathsOf(second)).toEqual(["a.txt"]);
    expect(await pathsOf(first)).toEqual(["base.txt"]);
  });

  it("reads the remote's main before a local one that holds unpushed work", async () => {
    await git("update-ref", "refs/remotes/origin/main", "HEAD");
    await commit("unpushed.txt", "u\n");
    const head = await commit("more.txt", "m\n");
    expect(await pathsOf(head)).toEqual(["more.txt", "unpushed.txt"]);
  });

  it("names both sides of a rename and a path with spaces and other letters", async () => {
    await git("switch", "-q", "-c", "own");
    await git("mv", "base.txt", "새 이름.txt");
    await git("commit", "-q", "-m", "rename");
    expect(await pathsOf(await git("rev-parse", "HEAD"))).toEqual(["base.txt", "새 이름.txt"]);
  });

  it("throws when the commit is missing or any Git read is stopped, and never reads as empty", async () => {
    await expect(readReviewedChange(root, "f".repeat(40))).rejects.toBeInstanceOf(GitRunError);
    await git("switch", "-q", "-c", "own");
    const head = await commit("a.txt", "a\n");
    for (const command of ["rev-parse", "merge-base", "diff"]) {
      stopped.command = command;
      await expect(readReviewedChange(root, head), command).rejects.toBeInstanceOf(GitRunError);
    }
    stopped.command = null;
    await land("own");
    stopped.command = "rev-list";
    await expect(readReviewedChange(root, head)).rejects.toBeInstanceOf(GitRunError);
  });
});

describe("how many lines a changed file has", () => {
  it("counts the last line with or without its newline, and none in an empty file", async () => {
    await git("switch", "-q", "-c", "own");
    await commit("ends.txt", "1\n2\n");
    await commit("open.txt", "1\n2\n3");
    const change = await readReviewedChange(root, await commit("empty.txt", ""));
    expect(await changedFileLines(root, change, "ends.txt")).toBe(2);
    expect(await changedFileLines(root, change, "open.txt")).toBe(3);
    expect(await changedFileLines(root, change, "empty.txt")).toBe(0);
  });

  it("reads a removed file as it was, and throws for one on neither side", async () => {
    await git("switch", "-q", "-c", "own");
    await git("rm", "-q", "base.txt");
    await git("commit", "-q", "-m", "remove");
    const change = await readReviewedChange(root, await git("rev-parse", "HEAD"));
    expect(await changedFileLines(root, change, "base.txt")).toBe(2);
    await expect(changedFileLines(root, change, "none.txt")).rejects.toBeInstanceOf(GitRunError);
  });
});
