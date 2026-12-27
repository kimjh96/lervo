import { mkdtemp, rm, symlink } from "node:fs/promises";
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
  it("names each commit made there with its branch, oldest first, and no merge or switch", async () => {
    const root = await repository();
    const first = await commit(root, { "a.ts": "1\n" });
    git(root, "checkout", "--quiet", "-b", "side");
    const side = await commit(root, { "b.ts": "1\n" });
    git(root, "checkout", "--quiet", "main");
    const second = await commit(root, { "c.ts": "1\n" });
    git(root, "merge", "--quiet", "--no-edit", "side");
    expect(await commitsMadeSince(root, since, soon())).toEqual([
      { hash: first, previous: null, branch: "main" },
      { hash: side, previous: first, branch: "side" },
      { hash: second, previous: first, branch: "main" },
    ]);
    expect(await commitsMadeSince(root, new Date(Date.now() + 60_000), soon())).toEqual([]);
  });

  it("leaves out a merge that was committed by hand, and names no branch for a detached HEAD", async () => {
    const root = await repository();
    const first = await commit(root, { "a.ts": "1\n" });
    git(root, "checkout", "--quiet", "--detach");
    const detached = await commit(root, { "b.ts": "1\n" });
    git(root, "checkout", "--quiet", "main");
    git(root, "checkout", "--quiet", "--detach");
    const last = await commit(root, { "c.ts": "1\n" });
    git(root, "merge", "--quiet", "--no-commit", detached);
    await commit(root, { "a.ts": "2\n" });
    const made = [
      { hash: first, previous: null, branch: "main" },
      { hash: detached, previous: first, branch: null },
      { hash: last, previous: first, branch: null },
    ];
    expect(await commitsMadeSince(root, since, soon())).toEqual(made);
    // The branch checked out since is not where a detached commit was made.
    git(root, "checkout", "--quiet", "main");
    expect(await commitsMadeSince(root, since, soon())).toEqual(made);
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
    expect(files.map(({ path }) => path).sort()).toEqual(["한 글.md"]);
    const text = files.find(({ path }) => path === "한 글.md")!.diff;
    expect(text).toContain("+diff --git a/x b/x\n+++ added");
    // A repository's first commit has nothing before it.
    const root0 = await writtenFilesOf(root, { hash: first, previous: null }, soon());
    expect(root0.map(({ path }) => path)).toEqual(["cut.ts", "gone.ts", "moved.ts"]);
  });

  it("reads a file that became a link beside the commit's other files", async () => {
    const root = await repository();
    const first = await commit(root, { "a.ts": "1\n", "link.ts": "1\n" });
    await rm(resolve(root, "link.ts"));
    await symlink("a.ts", resolve(root, "link.ts"));
    const hash = await commit(root, { "a.ts": "2\n", "z.ts": "3\n" });
    const files = await writtenFilesOf(root, { hash, previous: first }, soon());
    expect(files.map(({ path }) => path)).toEqual(["a.ts", "link.ts", "z.ts"]);
    expect(files[1]!.diff).toContain("+a.ts\n");
    expect(files[2]!.diff).toContain("+3\n");
  });

  it("gives a line moved out of a file it split as context, and a line written there as written", async () => {
    const root = await repository();
    const first = await commit(root, { "whole.ts": "wait(500);\nkeep();\nsend();\n" });
    const hash = await commit(root, {
      "whole.ts": "keep();\n",
      "moved.ts": "wait(500);\n\n",
      "part.ts": "if (ready) {\n  send();\n  wait(900);\n}\n",
    });
    const files = await writtenFilesOf(root, { hash, previous: first }, soon());
    expect(files.map(({ path }) => path)).toEqual(["part.ts"]);
    expect(files[0]!.diff).toContain("+if (ready) {\n   send();\n+  wait(900);\n+}\n");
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

const waiting = (path: string, quote: string, branch: string | null, commit: string) =>
  ({ id: `${path} ${quote} ${branch} ${commit}`, path, quote, branch, commit }) as WrittenBreak;

describe("how a checkout stands now (ADR-0968)", () => {
  it("says whether a line stands in its file on its branch, and unknown where it cannot look", async () => {
    const root = await repository();
    const head = await commit(root, { "a.ts": "wait(500);\n" });
    expect(await checkedOutHead(root)).toBe(head);
    expect(await checkedOutBranch(root)).toBe("main");
    const item = (path: string, quote: string, branch: string | null = "main", commit = head) =>
      waiting(path, quote, branch, commit);
    const items = [
      item("a.ts", "wait(500)"),
      item("a.ts", "wait(900)"),
      item("missing/a.ts", "x"),
      item("a.ts", "wait(500)", "side"),
      item(".git", "x"),
    ];
    const now = await writtenLinesNow(root, items);
    expect(items.map(now.presence)).toEqual(["present", "gone", "gone", "present", "unknown"]);
    git(root, "checkout", "--quiet", "--detach");
    expect(await checkedOutBranch(root)).toBeNull();
    const later = await commit(root, { "a.ts": "" });
    const [made, next] = [head, later].map((at) => item("a.ts", "wait(500)", null, at));
    const seen = async () =>
      [made!, next!].map((await writtenLinesNow(root, [made!, next!])).presence);
    expect(await seen()).toEqual(["gone", "gone"]);
    // The commit before it does not hold what it wrote, so nothing there says it was corrected.
    git(root, "checkout", "--quiet", "--detach", head);
    expect(await seen()).toEqual(["present", "not_looked"]);
    // One whose commit was made detached is found on a branch that holds it.
    git(root, "checkout", "--quiet", "-b", "kept", later);
    expect(await seen()).toEqual(["gone", "gone"]);
    // Where Git does not say what HEAD contains, a line that is not there says nothing.
    await write(root, ".git/config", "[");
    expect(await seen()).toEqual(["not_looked", "not_looked"]);
    expect((await writtenLinesNow(root, [made!, next!])).said).toBeNull();
  });

  it("asks Git only of the commits not already known to be outside this HEAD", async () => {
    const root = await repository();
    const base = await commit(root, { "a.ts": "wait(500);\n" });
    git(root, "checkout", "--quiet", "--detach");
    const away = await commit(root, { "b.ts": "1\n" });
    git(root, "checkout", "--quiet", "main");
    const [held, other] = [base, away].map((at) => waiting("a.ts", "wait(500)", null, at));
    const look = async (known?: { head: string; commits: string[] }) => {
      const { presence, said } = await writtenLinesNow(root, [held!, other!], known);
      return [presence(held!), presence(other!), said];
    };
    expect(await look()).toEqual(["present", "not_looked", { head: base, commits: [away] }]);
    expect(await look({ head: base, commits: [away] })).toEqual([
      "present",
      "not_looked",
      { head: base, commits: [] },
    ]);
    // What is known is taken as it is, which a wrong answer shows: Git would place `base` here.
    const known = [base, away];
    expect(await look({ head: base, commits: known })).toEqual(["not_looked", "not_looked", null]);
    expect(await look({ head: away, commits: known })).toEqual(await look());
  });
});
