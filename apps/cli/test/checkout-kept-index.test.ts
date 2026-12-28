import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lookAtCheckout } from "../src/checkout-changed-files.js";
import { readWithKeptIndex, type KeptIndexRead } from "../src/checkout-kept-index.js";

const execute = promisify(execFile);
let root = "";
let kept = "";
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
  ).stdout;
const put = (name: string, text: string) => writeFile(resolve(root, name), text);
const look = async () => (await lookAtCheckout(root, null)).changed?.sort();
const copies = async () =>
  (await readdir(kept).catch(() => [])).filter((name) => name.endsWith(".index"));
/** What Git says without any copy, which every look has to equal. */
const plain = async () =>
  (await git("--no-optional-locks", "status", "--porcelain", "-z", "-uall", "--no-renames"))
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => entry.slice(3))
    .sort();
/** The start of the next whole second, the unit Git compares file times in. */
const nextSecond = () => new Promise((done) => setTimeout(done, 1_010 - (Date.now() % 1_000)));

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-kept-index-"));
  kept = resolve(root, ".git/lervo/look-index");
  await git("init", "-q", "-b", "main");
  await mkdir(resolve(root, "deep/er"), { recursive: true });
  await put(".gitignore", "*.log\n");
  await put("a.ts", "a\n");
  await put("deep/er/b.ts", "b\n");
  await git("add", ".");
  await git("commit", "-q", "-m", "first");
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("a look with Lervo's copy of the index (ADR-1056)", () => {
  it("answers as Git does without it after each kind of change, over one copy", async () => {
    expect(await look()).toEqual([]);
    const [copy] = await copies();
    const changes: (() => Promise<unknown>)[] = [
      () => put("deep/er/new.ts", "n\n"),
      () => put("a.ts", "changed\n"),
      () => mkdir(resolve(root, "fresh/inner"), { recursive: true }),
      () => put("fresh/inner/one.ts", "1\n"),
      () => put("fresh/inner/two.log", "2\n"),
      () => rm(resolve(root, "deep/er/new.ts")),
      () => rename(resolve(root, "deep/er/b.ts"), resolve(root, "deep/b.ts")),
      () => put(".gitignore", "one.ts\n"),
      () => put(".git/info/exclude", "*.log\n"),
      () => rm(resolve(root, "fresh"), { recursive: true }),
    ];
    for (const change of changes) {
      await change();
      expect(await look()).toEqual(await plain());
    }
    expect(await copies()).toEqual([copy]);
  });

  it("copies again when the checkout's index changed, and keeps only that copy", async () => {
    await look();
    const [first] = await copies();
    await put("staged.ts", "s\n");
    await git("add", "staged.ts");
    expect(await look()).toEqual(["staged.ts"]);
    const later = await copies();
    expect(later).toHaveLength(1);
    expect(later).not.toEqual([first]);
    await git("commit", "-q", "-m", "second");
    expect(await look()).toEqual([]);
  });

  it("sees a file rewritten at its size in the second the index was written", async () => {
    await nextSecond();
    await put("a.ts", "1\n");
    await git("commit", "-q", "-a", "-m", "same second");
    await put("a.ts", "2\n");
    const seconds = async (path: string) => Math.floor((await stat(path)).mtimeMs / 1_000);
    expect(await seconds(resolve(root, "a.ts"))).toBe(await seconds(resolve(root, ".git/index")));
    await nextSecond();
    expect(await look()).toEqual(["a.ts"]);
    expect(await look()).toEqual(["a.ts"]);
  });

  it("leaves the owner's index and hooks alone", async () => {
    const hook = resolve(root, ".git/hooks/post-index-change");
    await mkdir(resolve(root, ".git/hooks"), { recursive: true });
    await writeFile(hook, `#!/bin/sh\ntouch "${root}/hook-ran.ts"\n`);
    await chmod(hook, 0o755);
    await git("config", "core.splitIndex", "true");
    await git("update-index", "--split-index");
    await rm(resolve(root, "hook-ran.ts"), { force: true });
    const shared = async () =>
      (await readdir(resolve(root, ".git"))).filter((name) => name.startsWith("sharedindex."));
    const sharedBefore = await shared();
    const index = resolve(root, ".git/index");
    const before = [await readFile(index), (await stat(index)).mtimeMs];
    await put("new.ts", "n\n");
    expect(await look()).toEqual(["new.ts"]);
    expect(await look()).toEqual(["new.ts"]);
    expect([await readFile(index), (await stat(index)).mtimeMs]).toEqual(before);
    expect(sharedBefore).toHaveLength(1);
    expect(await shared()).toEqual(sharedBefore);
    // The copy needs no part of the split index, which Git may remove.
    await rm(resolve(root, ".git", sharedBefore[0]!));
    expect(await look()).toEqual(["new.ts"]);
  });

  it("leaves a submodule's index and hooks alone, and names the submodule's changes", async () => {
    await git("clone", "-q", root, resolve(root, "sub"));
    await git("-c", "advice.addEmbeddedRepo=false", "add", "sub");
    await git("commit", "-q", "-m", "with a submodule");
    const inside = resolve(root, "sub/.git");
    const hook = resolve(inside, "hooks/post-index-change");
    await mkdir(resolve(inside, "hooks"), { recursive: true });
    await writeFile(hook, `#!/bin/sh\ntouch "${inside}/hook-ran"\n`);
    await chmod(hook, 0o755);
    // Only its time changed, which a Git that may write puts into the index.
    const old = new Date(Date.now() - 500_000);
    await utimes(resolve(root, "sub/a.ts"), old, old);
    const index = resolve(inside, "index");
    const state = async () => {
      const { ino, mtimeNs } = await stat(index, { bigint: true });
      return [ino, mtimeNs, await readFile(index, "hex")];
    };
    const before = await state();
    // The first look fills a copy, and the second reads it.
    expect(await look()).toEqual([]);
    expect(await copies()).toHaveLength(1);
    expect(await look()).toEqual([]);
    await put("sub/new.ts", "n\n");
    expect(await look()).toEqual(["sub"]);
    await rm(kept, { recursive: true });
    expect(await look()).toEqual(["sub"]);
    expect(await copies()).toHaveLength(1);
    expect(await state()).toEqual(before);
    expect(await readdir(inside)).not.toContain("hook-ran");
    // A changed file and a commit the checkout has not taken are named by both kinds of look too.
    await rm(resolve(root, "sub/new.ts"));
    for (const change of [
      () => put("sub/a.ts", "changed\n"),
      () => git("-C", "sub", "commit", "-q", "-a", "-m", "moved"),
    ]) {
      await change();
      await rm(kept, { recursive: true });
      expect(await look()).toEqual(["sub"]);
      expect(await look()).toEqual(["sub"]);
    }
  });

  it.each([
    { how: "with its files", args: ["rm", "-q", "sub"], named: [".gitmodules", "sub"] },
    { how: "from the index only", args: ["rm", "-q", "--cached", "sub"], named: ["sub", "sub/"] },
  ])("names a submodule taken out $how in the first look and the next", async ({ args, named }) => {
    await git("clone", "-q", root, resolve(root, "sub"));
    await git("-c", "advice.addEmbeddedRepo=false", "add", "sub");
    await put(".gitmodules", '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n');
    await git("add", ".gitmodules");
    await git("commit", "-q", "-m", "with a submodule");
    await git(...args);
    // The index names no submodule any more; only the last commit does.
    expect(await plain()).toEqual(named);
    expect(await look()).toEqual(named);
    expect(await copies()).toHaveLength(1);
    expect(await look()).toEqual(named);
  });

  it("lets Git name the untracked files without reading a directory that did not change", async () => {
    await put("deep/er/new.ts", "n\n");
    await look();
    // Git trusts only a directory older than the copy, by whole seconds.
    await nextSecond();
    await git("update-index", "--force-write-index");
    await look();
    const trace = resolve(root, ".git/trace");
    const answer = await readWithKeptIndex(
      resolve(root, ".git"),
      async ({ indexFile, settings, fills }) => {
        expect(fills).toBe(false);
        const { stdout } = await execute(
          "git",
          ["-C", root, "--no-optional-locks", ...settings, "status", "--porcelain", "-uall"],
          { env: { ...process.env, GIT_INDEX_FILE: indexFile, GIT_TRACE2_PERF: trace } },
        );
        return stdout;
      },
    );
    expect(answer).toBe("?? deep/er/new.ts\n");
    expect(await readFile(trace, "utf8")).toMatch(/opendir:0\b/u);
  });

  it("keeps no new copy where an earlier one cannot be removed", async () => {
    await mkdir(resolve(kept, "1-2-3-4.index"), { recursive: true });
    await put("new.ts", "n\n");
    expect(await look()).toEqual(["new.ts"]);
    expect(await readdir(kept)).toEqual(["1-2-3-4.index"]);
  });

  it("answers without a copy when there is no place for one", async () => {
    await mkdir(resolve(root, ".git/lervo"));
    await writeFile(kept, "in the way");
    await put("new.ts", "n\n");
    expect(await look()).toEqual(["new.ts"]);
  });

  it("answers without a copy that Git cannot read", async () => {
    await look();
    const [copy] = await copies();
    await writeFile(resolve(kept, copy!), "not an index");
    await put("new.ts", "n\n");
    expect(await look()).toEqual(["new.ts"]);
  });
});

describe("the copy a read uses", () => {
  const directory = () => resolve(root, ".git");
  const answer = async ({ indexFile, fills }: KeptIndexRead) => {
    await stat(indexFile);
    return fills ? "filled" : "kept";
  };

  it("is filled by the first read and only read by the next", async () => {
    expect(await readWithKeptIndex(directory(), answer)).toBe("filled");
    expect(await readWithKeptIndex(directory(), answer)).toBe("kept");
  });

  it("proves nothing when it was removed or replaced during the read", async () => {
    await readWithKeptIndex(directory(), answer);
    const removed = await readWithKeptIndex(directory(), async ({ indexFile }) => {
      await rm(indexFile);
      return "every file is new";
    });
    expect(removed).toBeNull();
    await readWithKeptIndex(directory(), answer);
    const replaced = await readWithKeptIndex(directory(), async ({ indexFile }) => {
      await rm(indexFile);
      await writeFile(indexFile, "another");
      return "every file is new";
    });
    expect(replaced).toBeNull();
  });

  it("is as old as the second its read began, so what changed since is read again", async () => {
    await readWithKeptIndex(directory(), async ({ indexFile }) => {
      await nextSecond();
      // Git writes the copy at the end, with the time of that write.
      await writeFile(indexFile, "filled");
      return "slow";
    });
    const [copy] = await copies();
    const { mtimeMs } = await stat(resolve(kept, copy!));
    expect(mtimeMs % 1_000).toBe(0);
    expect(Date.now() - mtimeMs).toBeGreaterThanOrEqual(1_000);
  });

  it("is not kept when its read fails, and a read stopped at its limit is not read again", async () => {
    const failed = await readWithKeptIndex(directory(), () => Promise.reject(new Error("no")));
    expect(failed).toBeNull();
    const stopped = Object.assign(new Error("stopped"), { killed: true });
    await expect(readWithKeptIndex(directory(), () => Promise.reject(stopped))).rejects.toBe(
      stopped,
    );
    expect(await readdir(kept)).toEqual([]);
  });

  it("clears what ended processes left, and nothing it does not know or that is still filling", async () => {
    await mkdir(kept, { recursive: true });
    const left = `${"a".repeat(16)}.tmp`;
    for (const name of [left, `${left}.lock`, "1-2-3-4.index", "notes.txt"])
      await writeFile(resolve(kept, name), "");
    await readWithKeptIndex(directory(), answer);
    const [copy] = await copies();
    expect((await readdir(kept)).sort()).toEqual([copy, left, `${left}.lock`, "notes.txt"].sort());
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 120_000 });
    try {
      await rm(resolve(kept, copy!));
      await readWithKeptIndex(directory(), answer);
    } finally {
      vi.useRealTimers();
    }
    expect((await readdir(kept)).sort()).toEqual([copy, "notes.txt"].sort());
  });

  it("is not cleared by a read beside it while it is filled from an index that is old", async () => {
    const old = new Date(Date.now() - 600_000);
    await utimes(resolve(root, ".git/index"), old, old);
    const outer = await readWithKeptIndex(directory(), async (index) => {
      expect(await readWithKeptIndex(directory(), answer)).toBe("filled");
      return answer(index);
    });
    expect(outer).toBe("filled");
    expect(await copies()).toHaveLength(1);
  });

  it("is never put or removed through a link", async () => {
    const outside = await mkdtemp(resolve(tmpdir(), "lervo-kept-outside-"));
    try {
      await writeFile(resolve(outside, "1-2-3-4.index"), "theirs");
      await mkdir(resolve(root, ".git/lervo"));
      await symlink(outside, kept);
      expect(await readWithKeptIndex(directory(), answer)).toBeNull();
      expect(await readdir(outside)).toEqual(["1-2-3-4.index"]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});
