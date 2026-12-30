// The base commit a view starts from: what it holds, and what is written to the repository for it.
import { execFileSync } from "node:child_process";
import { stat, utimes } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { writeBaseCommit } from "../src/knowledge-store-view-base-commit.js";
import { temporaryDirectory } from "./knowledge-store-checkout-fixture.js";

const LONG_AGO = new Date("2020-01-01T00:00:00.000Z");
const bytes = (text: string) => new TextEncoder().encode(text);

function git(root: string, args: readonly string[], input?: string): string {
  return execFileSync("git", ["-C", root, ...args], { input, encoding: "utf8" }).trim();
}

/** A repository of one commit that holds `kept.md` and `gone.md`, and that commit. */
async function repository(format: "sha1" | "sha256") {
  const root = await temporaryDirectory("lervo-view-base-");
  git(root, ["init", "--quiet", `--object-format=${format}`]);
  const blob = git(root, ["hash-object", "-w", "--stdin"], "committed\n");
  const tree = git(
    root,
    ["mktree"],
    `100644 blob ${blob}\tgone.md\n100755 blob ${blob}\tkept.md\n`,
  );
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
  return { root, head: git(root, [...identity, "commit-tree", tree, "-m", "first"]) };
}

const objectFile = (root: string, name: string) =>
  join(root, ".git/objects", name.slice(0, 2), name.slice(2));

describe("the base commit of a knowledge store view", () => {
  it.each(["sha1", "sha256"] as const)(
    "holds the head's files with the entries applied, in a %s repository",
    async (format) => {
      const { root, head } = await repository(format);
      const entries = new Map([
        ["docs/a.md", bytes("same words\n")],
        ["docs/b.md", bytes("same words\n")],
        ["empty.md", bytes("")],
        ["gone.md", null],
        ["kept.md", bytes("rewritten\n")],
      ]);
      const base = await writeBaseCommit(root, head, entries);
      expect(git(root, ["rev-parse", `${base}^`])).toBe(head);
      expect(git(root, ["ls-tree", "-r", "--format=%(objectmode) %(path)", base])).toBe(
        "100644 docs/a.md\n100644 docs/b.md\n100644 empty.md\n100755 kept.md",
      );
      for (const [path, content] of entries)
        if (content !== null)
          expect(execFileSync("git", ["-C", root, "show", `${base}:${path}`])).toEqual(
            Buffer.from(content),
          );
      expect(await writeBaseCommit(root, head, entries)).toBe(base);
    },
  );

  it("writes only what the repository does not hold yet", async () => {
    const { root, head } = await repository("sha1");
    const first = await writeBaseCommit(root, head, new Map([["docs/a.md", bytes("as before\n")]]));
    const held = objectFile(root, git(root, ["rev-parse", `${first}:docs/a.md`]));
    // Git gives an object it is asked to write again the time of that write.
    await utimes(held, LONG_AGO, LONG_AGO);
    const second = await writeBaseCommit(
      root,
      head,
      new Map([
        ["docs/a.md", bytes("as before\n")],
        ["docs/b.md", bytes("new\n")],
      ]),
    );
    expect(git(root, ["show", `${second}:docs/b.md`])).toBe("new");
    expect((await stat(held)).mtime).toEqual(LONG_AGO);
  });
});
