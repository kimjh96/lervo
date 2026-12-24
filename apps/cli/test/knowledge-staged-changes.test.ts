import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readStagedChanges } from "../src/knowledge-staged-changes.js";

/** More than any list here takes. */
const LIMIT_MS = 30_000;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A repository with `kept.md`, `docs/gone.md`, and `docs/moved.md` committed. */
async function repository() {
  const root = await mkdtemp(join(tmpdir(), "lervo-staged-changes-"));
  roots.push(root);
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await mkdir(join(root, "docs"));
  await writeFile(join(root, "kept.md"), "kept\n");
  await writeFile(join(root, "docs/gone.md"), "gone\n");
  await writeFile(join(root, "docs/moved.md"), "moved\n");
  git("add", "-A");
  git("commit", "-q", "-m", "chore: start");
  return { root, git };
}

describe("what a commit has staged (pli_a46381fb)", () => {
  it("names each change with its status, a move as a deletion and an addition", async () => {
    const { root, git } = await repository();
    await writeFile(join(root, "kept.md"), "changed\n");
    await writeFile(join(root, "새 문서\n두 줄.md"), "new\n");
    git("rm", "-q", "docs/gone.md");
    git("mv", "docs/moved.md", "moved.md");
    git("add", "-A");
    await writeFile(join(root, "not-staged.md"), "later\n");
    const changes = await readStagedChanges(root, process.env, LIMIT_MS);
    expect(changes).toHaveLength(5);
    expect(changes).toEqual(
      expect.arrayContaining([
        { status: "M", path: "kept.md" },
        { status: "A", path: "새 문서\n두 줄.md" },
        { status: "D", path: "docs/gone.md" },
        { status: "D", path: "docs/moved.md" },
        { status: "A", path: "moved.md" },
      ]),
    );
  });

  it("names every change from a folder, also where Git shows a folder only its own", async () => {
    const { root, git } = await repository();
    git("config", "diff.relative", "true");
    await writeFile(join(root, "kept.md"), "changed\n");
    git("rm", "-q", "docs/gone.md");
    git("add", "kept.md");
    expect(await readStagedChanges(join(root, "docs"), process.env, LIMIT_MS)).toEqual([
      { status: "D", path: "docs/gone.md" },
      { status: "M", path: "kept.md" },
    ]);
  });

  it.each(["LITERAL", "GLOB", "NOGLOB", "ICASE"])(
    "lists a folder by its exact name when the commit runs with GIT_%s_PATHSPECS",
    async (mode) => {
      const { root, git } = await repository();
      await mkdir(join(root, "DOCS*"));
      await writeFile(join(root, "DOCS*/new.md"), "new\n");
      git("rm", "-q", "docs/gone.md");
      git("add", "-A");
      const environment = { ...process.env, [`GIT_${mode}_PATHSPECS`]: "1" };
      expect(await readStagedChanges(root, environment, LIMIT_MS, "docs")).toEqual([
        { status: "D", path: "docs/gone.md" },
      ]);
    },
  );

  it("names nothing where nothing is staged, and throws where Git cannot say", async () => {
    const { root } = await repository();
    expect(await readStagedChanges(root, process.env, LIMIT_MS)).toEqual([]);
    await expect(readStagedChanges(join(root, "missing"), process.env, LIMIT_MS)).rejects.toThrow();
  });
});
