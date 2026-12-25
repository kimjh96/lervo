import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { WrittenBreak } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { checkedOutBranch, checkedOutHead, writtenLinesNow } from "../src/written-checkout.js";
import { commitsMadeSince, writtenFilesOf } from "../src/written-commit-files.js";
import { git, write } from "./knowledge-store-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-written-files-"));
  roots.push(root);
  git(root, "init", "--quiet", "--initial-branch=main");
  return root;
}
async function commit(root: string, files: Record<string, string>, ...args: string[]) {
  for (const [path, text] of Object.entries(files)) await write(root, path, text);
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "chore: step", ...args);
  return git(root, "rev-parse", "HEAD").trim();
}
const soon = () => performance.now() + 20_000;
const since = new Date(0);

describe("the commits made in a checkout (ADR-0968)", () => {
  it("names each commit made there, oldest first, and no merge, rebase, or switch", async () => {
    const root = await repository();
    const first = await commit(root, { "a.ts": "1\n" });
    git(root, "checkout", "--quiet", "-b", "side");
    const side = await commit(root, { "b.ts": "1\n" });
    git(root, "checkout", "--quiet", "main");
    const second = await commit(root, { "c.ts": "1\n" });
    git(root, "merge", "--quiet", "--no-edit", "side");
    expect(await commitsMadeSince(root, since, soon())).toEqual([
      { hash: first, previous: null },
      { hash: side, previous: first },
      { hash: second, previous: first },
    ]);
    expect(await commitsMadeSince(root, new Date(Date.now() + 60_000), soon())).toEqual([]);
  });

  it("rejects when the log of HEAD cannot be read", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-no-repository-"));
    roots.push(root);
    await expect(commitsMadeSince(root, since, soon())).rejects.toThrow("could not be read");
    expect(await checkedOutHead(root)).toBeNull();
  });
});

describe("the files a commit wrote (ADR-0968)", () => {
  it("gives each file with a written line, whatever its name or the repository's diff settings", async () => {
    const root = await repository();
    git(root, "config", "diff.noprefix", "true");
    git(root, "config", "color.ui", "always");
    const first = await commit(root, { "gone.ts": "1\n", "cut.ts": "1\n2\n", "moved.ts": "m\n" });
    git(root, "mv", "moved.ts", "to.ts");
    await rm(resolve(root, "gone.ts"));
    const hash = await commit(root, {
      "cut.ts": "1\n",
      "한 글.md": "diff --git a/x b/x\n++ added\n",
      "raw.bin": "\0\u0001\0",
    });
    const files = await writtenFilesOf(root, { hash, previous: first }, soon());
    expect(files.map(({ path }) => path).sort()).toEqual(["to.ts", "한 글.md"]);
    const text = files.find(({ path }) => path === "한 글.md")!.diff;
    expect(text).toContain("+diff --git a/x b/x\n+++ added");
    // A repository's first commit has nothing before it.
    const root0 = await writtenFilesOf(root, { hash: first, previous: null }, soon());
    expect(root0.map(({ path }) => path)).toEqual(["cut.ts", "gone.ts", "moved.ts"]);
  });

  it("gives only the amendment of an amended commit", async () => {
    const root = await repository();
    await commit(root, { "a.ts": "1\n" });
    await commit(root, { "b.ts": "1\n" });
    await commit(root, { "b.ts": "1\n2\n" }, "--amend");
    const amended = (await commitsMadeSince(root, since, soon())).at(-1)!;
    const [file, ...rest] = await writtenFilesOf(root, amended, soon());
    expect(rest).toEqual([]);
    expect(file!.diff).toContain(" 1\n+2\n");
  });
});

describe("how a checkout stands now (ADR-0968)", () => {
  it("says whether a line stands in its file on its branch, and unknown where it cannot look", async () => {
    const root = await repository();
    const head = await commit(root, { "a.ts": "wait(500);\n" });
    expect(await checkedOutHead(root)).toBe(head);
    expect(await checkedOutBranch(root)).toBe("main");
    const item = (path: string, quote: string, branch: string | null = "main") =>
      ({ path, quote, branch }) as WrittenBreak;
    const items = [
      item("a.ts", "wait(500)"),
      item("a.ts", "wait(900)"),
      item("missing/a.ts", "x"),
      item("a.ts", "wait(500)", "side"),
      item(".git", "x"),
    ];
    const now = await writtenLinesNow(root, "main", items);
    expect(items.map(now)).toEqual(["present", "gone", "gone", "unknown", "unknown"]);
    git(root, "checkout", "--quiet", "--detach");
    expect(await checkedOutBranch(root)).toBeNull();
    await writeFile(resolve(root, "a.ts"), "");
    const detached = item("a.ts", "wait(500)", null);
    expect((await writtenLinesNow(root, null, [detached]))(detached)).toBe("gone");
  });
});
