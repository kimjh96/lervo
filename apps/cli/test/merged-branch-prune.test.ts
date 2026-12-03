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

/** A branch with one commit of its own, from `main`. */
function branch(name: string): string {
  git(root, "switch", "-q", "-c", name, "main");
  git(root, "commit", "-q", "--allow-empty", "-m", name);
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
  recordPath = resolve(base, "pruned-branches.json");
  git(base, "init", "-q", "-b", "main", root);
  git(root, "commit", "-q", "--allow-empty", "-m", "base");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("pruning Lervo's branches whose work landed (ADR-0703)", () => {
  it("deletes only an ended conversation's merged branch nothing has checked out", async () => {
    const landed = branch("lervo/landed-abc123");
    branch("lervo/unmerged-abc124");
    const reading = branch("lervo/reading-abc125");
    const reopened = branch("lervo/reopened-abc126");
    const someone = branch("noel/feature");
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
    expect([...ended.get(root)!].sort()).toEqual([
      "lervo/landed-abc123",
      "lervo/reading-abc125",
      "lervo/unmerged-abc124",
    ]);
    const pruned = await pruneMergedLervoBranches(ended, recordPath);
    expect(pruned.map((entry) => entry.branch)).toEqual(["lervo/landed-abc123"]);
    expect(branches()).not.toContain("lervo/landed-abc123");
    for (const kept of ["lervo/unmerged-abc124", "lervo/reading-abc125", "lervo/reopened-abc126"])
      expect(branches()).toContain(kept);
    // The record brings it back.
    const written = JSON.parse(await readFile(recordPath, "utf8"));
    expect(written.pruned).toMatchObject([{ branch: "lervo/landed-abc123", commit: landed }]);
    execFileSync("sh", ["-c", written.pruned[0].restore]);
    expect(git(root, "rev-parse", "lervo/landed-abc123")).toBe(landed);
  });

  it("deletes nothing when it cannot record what brings a branch back", async () => {
    const landed = branch("lervo/landed-abc123");
    git(root, "merge", "-q", "--no-edit", landed);
    await writeFile(recordPath, "not json");
    const ended = new Map([[root, new Set(["lervo/landed-abc123"])]]);
    expect(await pruneMergedLervoBranches(ended, recordPath)).toEqual([]);
    expect(branches()).toContain("lervo/landed-abc123");
  });
});
