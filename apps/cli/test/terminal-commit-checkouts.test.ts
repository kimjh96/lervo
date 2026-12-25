// Which checkout a commit runs in, and what was committed there, read from real Git checkouts.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, expect, it } from "vitest";

import { commitPlace, filesCommittedElsewhere } from "../src/terminal-commit-checkouts.js";
import { afterFixtureCommit, commitFile } from "./knowledge-delivery-fixture.js";

const git = (root: string, ...args: string[]) =>
  execFileSync("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@e.invalid", ...args]);

let base = "";
const path = (...names: string[]) => join(base, ...names);

/** A checkout `main` with a linked worktree `side` and a clone, and one of another project. */
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "lervo-commit-place-")));
  for (const [name, projectId] of [
    ["main", "prj_commit_place_own"],
    ["other", "prj_commit_place_other"],
  ] as const) {
    await mkdir(path(name));
    git(path(name), "init", "-q", "-b", "main");
    await applyInitPlan(await createInitPlan({ root: path(name), projectId }));
    git(path(name), "add", "-A");
    git(path(name), "commit", "-q", "-m", "base");
  }
  git(path("main"), "worktree", "add", "-q", "-b", "side", path("side"));
  git(base, "clone", "-q", path("main"), path("clone"));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

it("tells the session's own checkout from another of its project, also through a link", async () => {
  const place = (directory?: string) => commitPlace(path("main"), directory);
  await mkdir(path("side/apps"));
  await symlink(path("side"), path("link"));
  expect(await place()).toEqual({ kind: "own" });
  expect(await place(path("main/.lervo"))).toEqual({ kind: "own" });
  expect(await place(path("side/apps"))).toEqual({ kind: "checkout", root: path("side") });
  expect(await place(path("link"))).toEqual({ kind: "checkout", root: path("side") });
  expect(await place(path("clone"))).toEqual({ kind: "checkout", root: path("clone") });
});

it("leaves another project's commit alone, and says when the place is not known", async () => {
  expect(await commitPlace(path("main"), path("other"))).toEqual({ kind: "ungoverned" });
  expect(await commitPlace(path("main"), base)).toEqual({ kind: "ungoverned" });
  // Inside the session's own checkout too, a directory not made yet may become a worktree.
  for (const directory of [path("unmade"), path("main/unmade")])
    expect(await commitPlace(path("main"), directory)).toEqual({ kind: "unknown", directory });
  await writeFile(path("side/.lervo/project.yaml"), "not a manifest");
  expect((await commitPlace(path("main"), path("side"))).kind).toBe("unknown");
});

it("names what was committed in the project's other checkouts since, beside each it could not look at", async () => {
  await afterFixtureCommit();
  const since = new Date().toISOString();
  await commitFile(path("side"), "s.ts", "s");
  await commitFile(path("other"), "o.ts", "o");
  const files = (...names: string[]) =>
    filesCommittedElsewhere(path("main"), { since, directories: names.map((name) => path(name)) });
  const seen = async (...names: string[]) => {
    const look = await files(...names);
    return [look.files.map((file) => file.path), look.unseen];
  };
  expect(await seen("side", "other", "main")).toEqual([["s.ts"], []]);
  // A directory that is gone hides nothing another one shows.
  expect(await seen("gone", "side")).toEqual([["s.ts"], [path("gone")]]);
  // Nor does a checkout whose index Git refuses.
  await commitFile(path("clone"), "c.ts", "c");
  await writeFile(path("clone/.git/index"), "not an index");
  expect(await seen("clone", "side")).toEqual([["s.ts"], [path("clone")]]);
});
