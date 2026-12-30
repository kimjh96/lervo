// ADR-0610: a file that already holds what the move would write there does not stop the base branch,
// and a file that differs in any way stops it with nothing changed, the index included.
import { execFileSync } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { alignAndRecordLocalBase, alignLocalBase } from "../src/local-base-alignment.js";
import { moveOverSameContent } from "../src/local-base-same-content.js";
import { commit, git, removeLocalBaseRepositories, repositories } from "./local-base-fixture.js";

afterEach(removeLocalBaseRepositories);

const LONG_AGO = new Date("2026-01-01T00:00:00.000Z");

type Repositories = Awaited<ReturnType<typeof repositories>>;

/** The remote changes `a.md`, adds `b.md` and `run.sh`, and deletes `gone.md`, in one move. */
async function behind(): Promise<Repositories & { target: string }> {
  const scene = await repositories();
  const { checkout, other, advance } = scene;
  await commit(checkout, "gone.md", "gone\n");
  await commit(checkout, "run.sh", "run\n");
  git(checkout, ["push", "--quiet", "origin", "main"]);
  git(other, ["pull", "--quiet", "--ff-only", "origin", "main"]);
  git(other, ["rm", "--quiet", "gone.md"]);
  await chmod(join(other, "run.sh"), 0o755);
  git(other, ["add", "run.sh"]);
  await writeFile(join(other, "a.md"), "new a\n");
  git(other, ["add", "a.md"]);
  const target = await advance("b.md", "b\n");
  return { ...scene, target };
}

/** What a held move must leave alone: each file's bytes and mode, the index, and the object count. */
async function state(checkout: string) {
  const files: Record<string, string> = {};
  for (const name of (await readdir(checkout, { recursive: true })).sort()) {
    if (name === ".git" || name.startsWith(".git/")) continue;
    const { mode } = await lstat(join(checkout, name));
    files[name] =
      `${mode.toString(8)} ${await readFile(join(checkout, name), "utf8").catch(() => "")}`;
  }
  return {
    files,
    index: git(checkout, ["ls-files", "--stage"]),
    objects: git(checkout, ["count-objects"]),
  };
}

const write = (path: string, content: string) => (checkout: string) =>
  writeFile(join(checkout, path), content);
const stage = (path: string) => async (checkout: string) => {
  git(checkout, ["add", "--all", path]);
};

type Step = (checkout: string) => Promise<unknown>;

const SAME: [string, Step[]][] = [
  ["an edit that is the same", [write("a.md", "new a\n")]],
  ["a staged edit that is the same", [write("a.md", "new a\n"), stage("a.md")]],
  ["an untracked file that is the same", [write("b.md", "b\n")]],
  ["a mode that is the same", [(checkout) => chmod(join(checkout, "run.sh"), 0o755)]],
  ["a deletion the move also makes", [(checkout) => rm(join(checkout, "gone.md"))]],
  [
    "every path, some staged",
    [
      write("a.md", "new a\n"),
      stage("a.md"),
      write("b.md", "b\n"),
      (checkout) => chmod(join(checkout, "run.sh"), 0o755),
      (checkout) => rm(join(checkout, "gone.md")),
    ],
  ],
];

const DIFFERENT: [string, Step[]][] = [
  ["an edit that differs", [write("a.md", "mine\n")]],
  ["a staged edit that differs", [write("a.md", "mine\n"), stage("a.md")]],
  [
    "a staged edit under a file that is the same",
    [write("a.md", "mine\n"), stage("a.md"), write("a.md", "new a\n")],
  ],
  ["an untracked file that differs", [write("b.md", "mine\n")]],
  [
    "an untracked file that differs only in its mode",
    [write("b.md", "b\n"), (checkout) => chmod(join(checkout, "b.md"), 0o755)],
  ],
  [
    "an edit that differs only in its mode",
    [write("a.md", "new a\n"), (checkout) => chmod(join(checkout, "a.md"), 0o755)],
  ],
  [
    "one path that differs while others are the same",
    [write("a.md", "new a\n"), write("b.md", "mine\n"), write("run.sh", "run\n")],
  ],
  [
    "a folder where the move has a file",
    [
      (checkout) => mkdir(join(checkout, "b.md")),
      write("b.md/mine.md", "mine\n"),
      write("a.md", "new a\n"),
    ],
  ],
  [
    "a link to a file that is the same",
    [write("kept.md", "b\n"), (checkout) => symlink("kept.md", join(checkout, "b.md"))],
  ],
];

const UNTRIED: [string, Step[]][] = [
  ["staged", [write("a.md", "mine\n"), stage("a.md"), write("a.md", "new a\n")]],
  ["in the file", [write("a.md", "mine\n")]],
];

const NOT_MOVED: [string, () => Promise<boolean>, boolean | string][] = [
  ["refuses again", async () => false, false],
  ["fails", () => Promise.reject(new Error("stopped")), "stopped"],
];

describe("moving the base branch over files that already hold its content (ADR-0610)", () => {
  it.each(SAME)("moves over %s", async (_name, steps) => {
    const { checkout, head, target } = await behind();
    for (const step of steps) await step(checkout);
    expect(await alignLocalBase(checkout)).toMatchObject({ status: "moved", to: target });
    expect(head()).toBe(target);
    expect(git(checkout, ["status", "--porcelain"])).toBe("");
    expect(await readFile(join(checkout, "a.md"), "utf8")).toBe("new a\n");
  });

  it("moves again right after, and past a file whose time alone changed", async () => {
    const { checkout, advance } = await behind();
    await writeFile(join(checkout, "a.md"), "new a\n");
    await alignLocalBase(checkout);
    await utimes(join(checkout, "b.md"), LONG_AGO, LONG_AGO);
    await advance("b.md", "newer b\n");
    const target = await advance("a.md", "newer a\n");
    expect(await alignLocalBase(checkout)).toMatchObject({ status: "moved", to: target });
  });

  it("does not write a file that is the same", async () => {
    const { checkout } = await behind();
    await writeFile(join(checkout, "a.md"), "new a\n");
    await utimes(join(checkout, "a.md"), LONG_AGO, LONG_AGO);
    const before = await lstat(join(checkout, "a.md"));
    expect(await alignLocalBase(checkout)).toMatchObject({ status: "moved" });
    const after = await lstat(join(checkout, "a.md"));
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
  });

  it("runs none of the owner's hooks", async () => {
    const { checkout } = await behind();
    await writeFile(join(checkout, "a.md"), "new a\n");
    const ran = join(checkout, ".git", "hooks-ran");
    for (const hook of ["post-index-change", "reference-transaction", "post-checkout"])
      await writeFile(
        join(checkout, ".git", "hooks", hook),
        `#!/bin/sh\necho ${hook} >> '${ran}'\n`,
        { mode: 0o755 },
      );
    git(checkout, ["update-ref", "refs/heads/probe", "HEAD"]);
    expect(await readFile(ran, "utf8")).toContain("reference-transaction");
    await rm(ran);
    expect(await alignAndRecordLocalBase(checkout, LONG_AGO.toISOString())).not.toHaveProperty(
      "localBase",
    );
    await expect(readFile(ran, "utf8")).rejects.toThrow("ENOENT");
  });

  it("keeps an edit at a path the move does not change", async () => {
    const { checkout, target } = await behind();
    await writeFile(join(checkout, "a.md"), "new a\n");
    await writeFile(join(checkout, "mine.md"), "mine\n");
    expect(await alignLocalBase(checkout)).toMatchObject({ status: "moved", to: target });
    expect(git(checkout, ["status", "--porcelain"])).toBe("?? mine.md");
    expect(await readFile(join(checkout, "mine.md"), "utf8")).toBe("mine\n");
  });

  it.each(DIFFERENT)("holds on %s, and changes nothing", async (_name, steps) => {
    const { checkout, head } = await behind();
    for (const step of steps) await step(checkout);
    const [tip, before] = [head(), await state(checkout)];
    expect(await alignLocalBase(checkout)).toEqual({
      status: "held",
      reason: "local_changes",
      head: tip,
    });
    expect(head()).toBe(tip);
    expect(await state(checkout)).toEqual(before);
  });

  it.each(UNTRIED)("leaves the index alone while something %s differs", async (_name, steps) => {
    const { checkout, head, target } = await behind();
    for (const step of steps) await step(checkout);
    await writeFile(join(checkout, "b.md"), "b\n");
    let tried = false;
    const moved = await moveOverSameContent(checkout, head(), target, async () => {
      tried = true;
      return false;
    });
    expect([moved, tried]).toEqual([false, false]);
  });

  it("does not move away from a commit that landed during the comparison", async () => {
    const { checkout, head, target } = await behind();
    const compared = head();
    await writeFile(join(checkout, "a.md"), "new a\n");
    const landed = await commit(checkout, "mine.md", "mine\n");
    const before = await state(checkout);
    const reset = async () => {
      git(checkout, ["reset", "--keep", "--quiet", target]);
      return true;
    };
    expect(await moveOverSameContent(checkout, compared, target, reset)).toBe(false);
    expect(head()).toBe(landed);
    expect(await state(checkout)).toEqual(before);
  });

  it("keeps an unresolved conflict at a path the move deletes", async () => {
    const { checkout, head } = await behind();
    const object = git(checkout, ["rev-parse", "HEAD:gone.md"]);
    git(checkout, ["rm", "--quiet", "--cached", "gone.md"]);
    execFileSync("git", ["update-index", "--index-info"], {
      cwd: checkout,
      input: `100644 ${object} 1\tgone.md\n100644 ${object} 2\tgone.md\n`,
    });
    await rm(join(checkout, "gone.md"));
    await writeFile(join(checkout, "b.md"), "b\n");
    const [tip, before] = [head(), await state(checkout)];
    expect(await alignLocalBase(checkout)).toMatchObject({ status: "held", head: tip });
    expect(await state(checkout)).toEqual(before);
  });

  it("holds when the move has two paths that one file answers for on some disks", async () => {
    const { checkout, other, advance, head } = await repositories();
    git(other, ["mv", "a.md", "A.md"]);
    await advance("b.md", "b\n");
    await writeFile(join(checkout, "b.md"), "b\n");
    const [tip, before] = [head(), await state(checkout)];
    expect(await alignLocalBase(checkout)).toMatchObject({ status: "held", head: tip });
    expect(await state(checkout)).toEqual(before);
  });

  it("keeps the bytes of an edit made while it moves", async () => {
    const { checkout, head, target } = await behind();
    await writeFile(join(checkout, "a.md"), "new a\n");
    const moved = await moveOverSameContent(checkout, head(), target, async () => {
      await writeFile(join(checkout, "a.md"), "mine\n");
      git(checkout, ["reset", "--keep", "--quiet", target]);
      return true;
    });
    expect(moved).toBe(true);
    expect(await readFile(join(checkout, "a.md"), "utf8")).toBe("mine\n");
    expect(git(checkout, ["status", "--porcelain"])).toBe("M a.md");
  });

  it.each(NOT_MOVED)("puts the index back when the move %s", async (_name, move, outcome) => {
    const { checkout, head, target } = await behind();
    await writeFile(join(checkout, "a.md"), "new a\n");
    await writeFile(join(checkout, "b.md"), "b\n");
    await rm(join(checkout, "gone.md"));
    const before = await state(checkout);
    expect(
      await moveOverSameContent(checkout, head(), target, move).catch(
        (error: Error) => error.message,
      ),
    ).toBe(outcome);
    expect(await state(checkout)).toEqual(before);
  });
});
