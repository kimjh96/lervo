import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bringsNewWork, commitNamed, committedSince } from "../src/work-commits.js";

const execute = promisify(execFile);
let base = "";
/** The main checkout, where others commit. */
let root = "";
/** The worker's own worktree. */
let own = "";

const gitIn = async (directory: string, ...args: string[]) => {
  const who = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
  return (await execute("git", ["-C", directory, ...who, ...args])).stdout.trim();
};

async function commitIn(directory: string, text: string, file = "file.txt"): Promise<string> {
  await writeFile(resolve(directory, file), text);
  await gitIn(directory, "add", ".");
  await gitIn(directory, "commit", "-q", "-m", text);
  return gitIn(directory, "rev-parse", "HEAD");
}

const head = () => gitIn(own, "rev-parse", "HEAD");
/** The reflog keeps whole seconds. */
const past = () => Date.now() - 60_000;
const soon = () => Date.now() + 60_000;
const isNew = (commit: string, earlier: string[] = [], takenMs = past()) =>
  bringsNewWork({ worktree: own, commit, earlier, takenMs });

beforeEach(async () => {
  base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-work-commits-")));
  root = resolve(base, "main");
  own = resolve(base, "own");
  await execute("git", ["init", "-q", "-b", "main", root]);
  await commitIn(root, "start");
  await gitIn(root, "worktree", "add", "-q", "-b", "own", own);
});
afterEach(() => rm(base, { recursive: true, force: true }));

describe("a commit named to lervo work (ADR-0700)", () => {
  it("is found by a short name or a branch, and only when it exists", async () => {
    const first = await commitIn(root, "one");
    expect(await commitNamed(root, first.slice(0, 9))).toBe(first);
    expect(await commitNamed(root, "main")).toBe(first);
    expect(await commitNamed(root, "f".repeat(40))).toBeNull();
    expect(await commitNamed(root, "not-a-commit")).toBeNull();
    expect(await commitNamed(root, "--all")).toBeNull();
    expect(await commitNamed(root, `${first}:file.txt`)).toBeNull();
  });
});

describe("whether a result brings something new (ADR-0700)", () => {
  it("does with what the worker committed itself since it took the work", async () => {
    const first = await commitIn(own, "one");
    const second = await commitIn(own, "two");
    expect(await isNew(first)).toBe(true);
    expect(await isNew(second, [first])).toBe(true);
    // The same work before it was taken.
    expect(await isNew(second, [first], soon())).toBe(false);
  });

  it("does not with another's commits, however many there are, merged or not", async () => {
    const others = [
      await commitIn(root, "a"),
      await commitIn(root, "b"),
      await commitIn(root, "c"),
    ];
    const earlier: string[] = [];
    for (const other of others) {
      expect(await isNew(other, earlier)).toBe(false);
      earlier.push(other);
    }
    await gitIn(own, "merge", "-q", "--no-ff", "-m", "merge", "main");
    expect(await isNew(await head())).toBe(false);
    await gitIn(own, "reset", "-q", "--hard", others[0]!);
    expect(await isNew(await head())).toBe(false);
    await gitIn(own, "cherry-pick", others[1]!);
    expect(await isNew(await head())).toBe(false);
  });

  it("does not with a change that was taken back and made again", async () => {
    const first = await commitIn(own, "one");
    expect(await isNew(first)).toBe(true);
    await gitIn(own, "revert", "--no-edit", "HEAD");
    expect(await isNew(await head(), [first])).toBe(false);
    const again = await commitIn(own, "one");
    expect(await isNew(again, [first])).toBe(false);
    // Nor when something of others came in between, so the whole tree differs.
    await commitIn(root, "theirs", "theirs.txt");
    await gitIn(own, "merge", "-q", "-m", "merge", "main");
    const back = await commitIn(own, "start");
    expect(await isNew(back, [first])).toBe(false);
    expect(await isNew(await commitIn(own, "one"), [first])).toBe(false);
  });

  it("does not when it was given before, is older, or only its message changed", async () => {
    const first = await commitIn(own, "one");
    const second = await commitIn(own, "two");
    expect(await isNew(second, [first, second])).toBe(false);
    expect(await isNew(first, [second])).toBe(false);
    await gitIn(own, "commit", "-q", "--amend", "-m", "reworded");
    expect(await isNew(await head(), [second])).toBe(false);
    await gitIn(own, "commit", "-q", "--allow-empty", "-m", "empty");
    expect(await isNew(await head(), [second])).toBe(false);
  });

  it("does after a rebase or an amend that holds something new, and not twice", async () => {
    const first = await commitIn(own, "one");
    const second = await commitIn(own, "two", "second.txt");
    await commitIn(root, "theirs", "theirs.txt");
    await gitIn(own, "rebase", "-q", "main");
    const rebased = await head();
    expect(rebased).not.toBe(second);
    expect(await isNew(rebased, [first])).toBe(true);
    expect(await isNew(rebased, [first, second])).toBe(false);
    await writeFile(resolve(own, "second.txt"), "three");
    await gitIn(own, "commit", "-q", "-a", "--amend", "--no-edit");
    expect(await isNew(await head(), [first, rebased])).toBe(true);
  });

  describe("a merge the worker committed (pli_4b5dfd7e)", () => {
    const lines = (...changed: [number, string][]) => {
      const all = ["a", "b", "c", "d", "e", "f", "g", "h"];
      for (const [index, text] of changed) all[index] = text;
      return `${all.join("\n")}\n`;
    };
    /** A merge of main the worker commits itself, after `settle` decides each conflict. */
    async function merged(settle: () => Promise<unknown>): Promise<string> {
      await gitIn(own, "merge", "-q", "--no-commit", "main").catch(() => undefined);
      await settle();
      await gitIn(own, "add", ".");
      await gitIn(own, "commit", "-q", "--no-edit");
      return head();
    }

    it("does with a conflict it resolved, once", async () => {
      const mine = await commitIn(own, "mine");
      await commitIn(root, "theirs");
      const resolved = await merged(() => writeFile(resolve(own, "file.txt"), "both"));
      expect(await gitIn(own, "log", "-g", "-n1", "--format=%gs")).toMatch(/^commit \(merge\):/u);
      expect(await isNew(resolved, [mine])).toBe(true);
      expect(await isNew(resolved, [mine, resolved])).toBe(false);
      expect(await committedSince(own, past())).toBe(true);
    });

    it("does not with what Git merged itself, a side it kept, or a reworded merge", async () => {
      await commitIn(root, lines());
      await gitIn(own, "merge", "-q", "main");
      const mine = await commitIn(own, lines([0, "A"]));
      // Both change the same file in parts apart, which Git merges with no conflict.
      await commitIn(root, lines([7, "H"]));
      expect(await isNew(await merged(async () => undefined), [mine])).toBe(false);
      await gitIn(own, "commit", "-q", "--amend", "-m", "reworded merge");
      expect(await isNew(await head(), [mine])).toBe(false);
      await commitIn(root, lines([0, "theirs"], [7, "H"]));
      const kept = await merged(() => gitIn(own, "checkout", "--theirs", "file.txt"));
      expect(await isNew(kept, [mine])).toBe(false);
    });
  });

  it("does with a removed file, once", async () => {
    await gitIn(own, "rm", "-q", "file.txt");
    await gitIn(own, "commit", "-q", "-m", "remove");
    const removed = await head();
    expect(await isNew(removed)).toBe(true);
    expect(await isNew(removed, [removed])).toBe(false);
  });

  it("does not when Git cannot be read", async () => {
    expect(await isNew("f".repeat(40))).toBe(false);
    const commit = await commitIn(own, "one");
    expect(
      await bringsNewWork({
        worktree: resolve(base, "gone"),
        commit,
        earlier: [],
        takenMs: past(),
      }),
    ).toBe(false);
  });
});

describe("whether a worktree made a commit of its own (ADR-0700)", () => {
  it("counts one that brings something, made here since then", async () => {
    await commitIn(own, "one");
    expect(await committedSince(own, past())).toBe(true);
    expect(await committedSince(own, soon())).toBe(false);
  });

  it("does not count an empty commit, a merge, a reworded one, or another worktree's", async () => {
    await gitIn(own, "commit", "-q", "--allow-empty", "-m", "empty");
    await commitIn(root, "elsewhere");
    await gitIn(own, "merge", "-q", "-m", "merge", "main");
    await gitIn(own, "commit", "-q", "--amend", "-m", "reworded merge");
    expect(await committedSince(own, past())).toBe(false);
  });

  it("does not count a change that was taken back and made again", async () => {
    await commitIn(own, "one");
    await new Promise((done) => setTimeout(done, 1100));
    const since = Date.now();
    await new Promise((done) => setTimeout(done, 1100));
    await gitIn(own, "revert", "--no-edit", "HEAD");
    await commitIn(own, "one");
    expect(await committedSince(own, since)).toBe(false);
    await commitIn(own, "two");
    expect(await committedSince(own, since)).toBe(true);
  });
});
