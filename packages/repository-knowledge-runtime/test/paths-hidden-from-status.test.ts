import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { hiddenFromStatusDigest } from "../src/paths-hidden-from-status.js";

const execute = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function git(root: string, ...args: string[]): Promise<string> {
  const identity = ["-c", "user.name=Lervo", "-c", "user.email=lervo@example.invalid"];
  return (await execute("git", ["-C", root, ...identity, ...args])).stdout;
}

async function repository() {
  const parent = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-hidden-")));
  roots.push(parent);
  const root = resolve(parent, "repository");
  await execute("git", ["init", "-q", root]);
  await writeFile(resolve(root, "a.md"), "a\n");
  await writeFile(resolve(root, "b.md"), "b\n");
  await git(root, "add", ".");
  await git(root, "commit", "-qm", "first");
  return { parent, root };
}

/** Looks at one root, and counts how often a look listed the paths. */
function looksAt(root: string) {
  const looks = {
    listings: 0,
    meanwhile: null as (() => Promise<unknown>) | null,
    look: () =>
      hiddenFromStatusDigest(root, async (args) => {
        looks.listings += 1;
        const listed = await git(root, ...args);
        await looks.meanwhile?.();
        return listed;
      }),
  };
  return looks;
}

const hide = (root: string) => git(root, "update-index", "--assume-unchanged", "a.md");
const show = (root: string) => git(root, "update-index", "--no-assume-unchanged", "a.md");

describe("the paths hidden from git status (ADR-1051)", () => {
  it("lists the index once while nothing writes it, whatever the working tree does", async () => {
    const { root } = await repository();
    const looks = looksAt(root);
    const first = await looks.look();
    await appendFile(resolve(root, "b.md"), "edited\n");
    expect([await looks.look(), await looks.look()]).toEqual([first, first]);
    expect(looks.listings).toBe(1);
  });

  it("sees a path hidden and shown again", async () => {
    const { root } = await repository();
    const looks = looksAt(root);
    const shown = await looks.look();
    await hide(root);
    const hidden = await looks.look();
    await show(root);
    expect(hidden).not.toBe(shown);
    expect(await looks.look()).toBe(shown);
    expect(looks.listings).toBe(3);
  });

  // Git drops the bit of a file that is there in memory only, so the index file stays as it was.
  it.each([["--no-cone"], ["--cone"], ["--cone", "--sparse-index"]])(
    "sees a file of a sparse checkout put back and removed by hand (%s %s)",
    async (...mode) => {
      const { root } = await repository();
      const file = resolve(root, "docs/c.md");
      const putBack = async () => {
        await mkdir(resolve(root, "docs"), { recursive: true });
        await writeFile(file, "c\n");
      };
      await putBack();
      await git(root, "add", ".");
      await git(root, "commit", "-qm", "second");
      await git(root, "sparse-checkout", "set", ...mode, mode[0] === "--cone" ? "src" : "/*.md");
      const index = async () => (await stat(resolve(root, ".git/index"), { bigint: true })).ino;
      const written = await index();
      const looks = looksAt(root);
      const removed = await looks.look();
      await putBack();
      const back = await looks.look();
      await rm(resolve(root, "docs"), { recursive: true });
      expect([await looks.look(), await looks.look()]).toEqual([removed, removed]);
      expect(back).not.toBe(removed);
      expect(await index()).toBe(written);
      // One listing as the index was written, then one per look.
      expect(looks.listings).toBe(5);
    },
  );

  it("sees a skip-worktree path hidden and shown again without a sparse checkout", async () => {
    const { root } = await repository();
    const looks = looksAt(root);
    const shown = await looks.look();
    await git(root, "update-index", "--skip-worktree", "a.md");
    expect(await looks.look()).not.toBe(shown);
    await git(root, "update-index", "--no-skip-worktree", "a.md");
    expect([await looks.look(), await looks.look()]).toEqual([shown, shown]);
    expect(looks.listings).toBe(4);
  });

  it("sees a path with both bits removed by hand in a sparse checkout", async () => {
    const { root } = await repository();
    await git(root, "config", "core.sparseCheckout", "true");
    await git(root, "update-index", "--assume-unchanged", "a.md");
    await git(root, "update-index", "--skip-worktree", "a.md");
    const looks = looksAt(root);
    const there = await looks.look();
    await rm(resolve(root, "a.md"));
    expect(await looks.look()).not.toBe(there);
  });

  it("does not keep an answer the index outran while it was listed", async () => {
    const { root } = await repository();
    const looks = looksAt(root);
    looks.meanwhile = () => hide(root);
    const outrun = await looks.look();
    looks.meanwhile = null;
    expect(await looks.look()).not.toBe(outrun);
    expect(looks.listings).toBe(2);
  });

  it("reads the index of a linked worktree, apart from the main one", async () => {
    const { parent, root } = await repository();
    const linked = resolve(parent, "linked");
    await git(root, "worktree", "add", "-q", "--detach", linked);
    const [main, other] = [looksAt(root), looksAt(linked)];
    const shown = await main.look();
    expect(await other.look()).toBe(shown);
    await hide(linked);
    expect(await other.look()).not.toBe(shown);
    expect(await main.look()).toBe(shown);
    expect([main.listings, other.listings]).toEqual([1, 2]);
  });

  it("lists on every look when the index cannot be observed", async () => {
    const { root } = await repository();
    await rm(resolve(root, ".git/index"));
    const looks = looksAt(root);
    await looks.look();
    await looks.look();
    expect(looks.listings).toBe(2);
  });

  it("passes a failed listing on and keeps no answer from it", async () => {
    const { root } = await repository();
    const failed = hiddenFromStatusDigest(root, () => Promise.reject(new Error("git failed")));
    await expect(failed).rejects.toThrow("git failed");
    const looks = looksAt(root);
    await looks.look();
    expect(looks.listings).toBe(1);
  });
});
