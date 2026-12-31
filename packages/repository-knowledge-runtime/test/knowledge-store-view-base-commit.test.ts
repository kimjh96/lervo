// The base commit a view starts from: what it holds, and what is written to the repository for it.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, stat, utimes } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { writeBaseCommit } from "../src/knowledge-store-view-base-commit.js";
import { temporaryDirectory } from "./knowledge-store-checkout-fixture.js";

const HEAD_DATE = "2024-05-06T07:08:09+09:00";
const LONG_AGO = new Date("2020-01-01T00:00:00.000Z");
const bytes = (text: string) => new TextEncoder().encode(text);

function git(root: string, args: readonly string[], input?: string): string {
  return execFileSync("git", ["-C", root, ...args], { input, encoding: "utf8" }).trim();
}

/** A repository of one commit that holds `gone.md`, `kept.md`, and `still.md`, and that commit. */
async function repository(format: "sha1" | "sha256") {
  const root = await temporaryDirectory("lervo-view-base-");
  git(root, ["init", "--quiet", `--object-format=${format}`]);
  const blob = git(root, ["hash-object", "-w", "--stdin"], "committed\n");
  const tree = git(
    root,
    ["mktree"],
    `100644 blob ${blob}\tgone.md\n100755 blob ${blob}\tkept.md\n100644 blob ${blob}\tstill.md\n`,
  );
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
  vi.stubEnv("GIT_COMMITTER_DATE", HEAD_DATE);
  const head = git(root, [...identity, "commit-tree", tree, "-m", "first"]);
  vi.unstubAllEnvs();
  return { root, head };
}

const objectFile = (root: string, name: string) =>
  join(root, ".git/objects", name.slice(0, 2), name.slice(2));

describe("the base commit of a knowledge store view", () => {
  afterEach(() => vi.unstubAllEnvs());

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
        "100644 docs/a.md\n100644 docs/b.md\n100644 empty.md\n100755 kept.md\n100644 still.md",
      );
      for (const [path, content] of entries)
        if (content !== null)
          expect(execFileSync("git", ["-C", root, "show", `${base}:${path}`])).toEqual(
            Buffer.from(content),
          );
      expect(await writeBaseCommit(root, head, entries)).toBe(base);
    },
  );

  it("is the same commit wherever it is built: Lervo's name and the head's date", async () => {
    const { root, head } = await repository("sha1");
    const base = await writeBaseCommit(root, head, new Map([["docs/a.md", bytes("new\n")]]));
    expect(git(root, ["show", "--no-patch", "--format=%an %ae %aI|%cn %ce %cI", base])).toBe(
      `Lervo lervo@lervo.invalid ${HEAD_DATE}|Lervo lervo@lervo.invalid ${HEAD_DATE}`,
    );
  });

  it("leaves the checkout's index as it was and no temporary file behind", async () => {
    const { root, head } = await repository("sha1");
    const temporary = await temporaryDirectory("lervo-view-base-tmp-");
    vi.stubEnv("TMPDIR", temporary);
    await writeBaseCommit(root, head, new Map([["docs/a.md", bytes("new\n")]]));
    expect(git(root, ["ls-files"])).toBe("");
    expect(await readdir(temporary)).toEqual([]);
  });

  it("stores the bytes as they are where the repository converts line ends", async () => {
    const { root, head } = await repository("sha1");
    git(root, ["config", "core.autocrlf", "input"]);
    const base = await writeBaseCommit(root, head, new Map([["docs/a.md", bytes("one\r\n")]]));
    expect(execFileSync("git", ["-C", root, "show", `${base}:docs/a.md`])).toEqual(
      Buffer.from("one\r\n"),
    );
  });

  it("asks no remote for a content a partial clone does not hold", async () => {
    const { root, head } = await repository("sha1");
    git(root, ["config", "core.repositoryFormatVersion", "1"]);
    git(root, ["config", "extensions.partialClone", "origin"]);
    git(root, ["config", "remote.origin.promisor", "true"]);
    git(root, ["config", "remote.origin.url", root]);
    const asked = join(root, "asked");
    git(root, ["config", "remote.origin.uploadpack", `touch '${asked}';`]);
    const base = await writeBaseCommit(root, head, new Map([["docs/a.md", bytes("new\n")]]));
    expect(git(root, ["show", `${base}:docs/a.md`])).toBe("new");
    expect(existsSync(asked)).toBe(false);
  });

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
