import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { HostedLaunchRecord } from "../src/hosted-launch-records.js";
import { endedLervoBranches, pruneMergedLervoBranches } from "../src/merged-branch-prune.js";

let base = "";
let root = "";
let recordPath = "";

const git = (cwd: string, ...arguments_: string[]) =>
  execFileSync(
    "git",
    ["-C", cwd, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...arguments_],
    { encoding: "utf8" },
  ).trim();

const branches = () =>
  git(root, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");

/** A branch with one commit of its own, from `main`, that adds a file: an empty one holds no work. */
async function branch(name: string): Promise<string> {
  git(root, "switch", "-q", "-c", name, "main");
  await writeFile(resolve(root, `${name.split("/")[1]}.txt`), "work\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", name);
  git(root, "switch", "-q", "main");
  return git(root, "rev-parse", name);
}

const launch = (workspaceId: string, name: string, retired: boolean) =>
  ({
    workspaceId,
    projectId: "prj_prune",
    branch: name,
    ...(retired ? { retiredAt: "2026-12-04T00:00:00.000Z" } : {}),
  }) as HostedLaunchRecord;

beforeEach(async () => {
  base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-prune-")));
  root = resolve(base, "repo");
  recordPath = resolve(base, "conversation-cleanup.json");
  git(base, "init", "-q", "-b", "main", root);
  git(root, "commit", "-q", "--allow-empty", "-m", "base");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("pruning Lervo's branches whose work landed (ADR-0703)", () => {
  it("deletes only an ended conversation's merged branch nothing has checked out", async () => {
    const landed = await branch("lervo/landed-abc123");
    await branch("lervo/unmerged-abc124");
    const reading = await branch("lervo/reading-abc125");
    const reopened = await branch("lervo/reopened-abc126");
    const someone = await branch("noel/feature");
    for (const merged of [landed, reading, reopened, someone])
      git(root, "merge", "-q", "--no-edit", merged);
    git(root, "worktree", "add", "-q", resolve(base, "reader"), "lervo/reading-abc125");
    const records = [
      launch("wsp_1", "lervo/landed-abc123", true),
      launch("wsp_2", "lervo/unmerged-abc124", true),
      launch("wsp_3", "lervo/reading-abc125", true),
      launch("wsp_4", "lervo/reopened-abc126", true),
      launch("wsp_4", "lervo/reopened-abc126", false),
      launch("wsp_5", "noel/feature", true),
    ];
    const ended = endedLervoBranches(records, new Map([["prj_prune", root]]));
    expect([...ended.get(root)!.branches].sort()).toEqual([
      "lervo/landed-abc123",
      "lervo/reading-abc125",
      "lervo/unmerged-abc124",
    ]);
    const pruned = await pruneMergedLervoBranches(ended, recordPath);
    expect(ended.get(root)?.projectId).toBe("prj_prune");
    expect(pruned.map((entry) => entry.branch)).toEqual(["lervo/landed-abc123"]);
    expect(branches()).not.toContain("lervo/landed-abc123");
    for (const kept of ["lervo/unmerged-abc124", "lervo/reading-abc125", "lervo/reopened-abc126"])
      expect(branches()).toContain(kept);
    // The record brings it back.
    const written = JSON.parse(await readFile(recordPath, "utf8"));
    expect(written.prunedBranches).toMatchObject([
      { branch: "lervo/landed-abc123", commit: landed, projectId: "prj_prune" },
    ]);
    execFileSync("sh", ["-c", written.prunedBranches[0].restore]);
    expect(git(root, "rev-parse", "lervo/landed-abc123")).toBe(landed);
  });

  it("deletes nothing when it cannot record what brings a branch back", async () => {
    const landed = await branch("lervo/landed-abc123");
    git(root, "merge", "-q", "--no-edit", landed);
    await writeFile(recordPath, "not json");
    const ended = new Map([
      [root, { projectId: "prj_prune", branches: new Set(["lervo/landed-abc123"]) }],
    ]);
    expect(await pruneMergedLervoBranches(ended, recordPath)).toEqual([]);
    expect(branches()).toContain("lervo/landed-abc123");
  });

  it("keeps the commit of a branch the default branch holds only as patch copies", async () => {
    git(base, "init", "-q", "--bare", "-b", "main", resolve(base, "origin.git"));
    git(root, "remote", "add", "origin", resolve(base, "origin.git"));
    git(root, "push", "-q", "-u", "origin", "main");
    git(root, "switch", "-q", "-c", "lervo/copied-abc127", "main");
    await writeFile(resolve(root, "copied.txt"), "copied\n");
    git(root, "add", "copied.txt");
    git(root, "commit", "-q", "-m", "copied");
    const copied = git(root, "rev-parse", "HEAD");
    git(root, "switch", "-q", "main");
    git(root, "commit", "-q", "--allow-empty", "-m", "meanwhile on main");
    git(root, "cherry-pick", copied);
    // The default branch holds its change, but not its commit.
    expect(() => git(root, "merge-base", "--is-ancestor", copied, "main")).toThrow();
    const ended = new Map([
      [root, { projectId: "prj_prune", branches: new Set(["lervo/copied-abc127"]) }],
    ]);
    const [pruned] = await pruneMergedLervoBranches(ended, recordPath);
    expect(pruned).toMatchObject({
      branch: "lervo/copied-abc127",
      ref: "refs/lervo/pruned/lervo/copied-abc127",
    });
    git(root, "reflog", "expire", "--expire=now", "--all");
    git(root, "gc", "-q", "--prune=now");
    execFileSync("sh", ["-c", pruned!.restore]);
    expect(git(root, "rev-parse", "lervo/copied-abc127")).toBe(copied);
  });

  it.each(["ahead of its upstream", "without an upstream"])(
    "finds the copies in a default branch %s, and keeps a change of the branch's own",
    async (state) => {
      if (state === "ahead of its upstream") {
        git(base, "init", "-q", "--bare", "-b", "main", resolve(base, "origin.git"));
        git(root, "remote", "add", "origin", resolve(base, "origin.git"));
        git(root, "push", "-q", "-u", "origin", "main");
      }
      git(root, "commit", "-q", "--allow-empty", "-m", "only on the local main");
      const copied = await branch("lervo/copied-abc127");
      await branch("lervo/own-abc128");
      git(root, "commit", "-q", "--allow-empty", "-m", "meanwhile on main");
      git(root, "cherry-pick", copied);
      const names = ["lervo/copied-abc127", "lervo/own-abc128"];
      const ended = new Map([[root, { projectId: "prj_prune", branches: new Set(names) }]]);
      const pruned = await pruneMergedLervoBranches(ended, recordPath);
      expect(pruned.map((entry) => entry.branch)).toEqual(["lervo/copied-abc127"]);
      expect(branches()).toContain("lervo/own-abc128");
    },
  );
});
