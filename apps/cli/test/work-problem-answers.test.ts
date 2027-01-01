import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { approvedSinceKey } from "@lervo/repository-knowledge";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";

import { readProblemAnswers } from "../src/work-problem-answers.js";
import { runGit } from "../src/workspace-base-git.js";

const FOUND_AT = 1_790_000_000;

describe("what Git says of the approvals after a problem (pli_d1b5974c)", () => {
  let root = "";
  /** Commits on `from`, committed `seconds` after the problem's commit; returns the commit. */
  const commit = async (name: string, from: string | null, seconds: number): Promise<string> => {
    if (from !== null) await runGit(root, ["checkout", "-q", "--detach", from]);
    const date = `${FOUND_AT + seconds} +0000`;
    const env = { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    const who = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
    await runGit(root, [...who, "commit", "-q", "--allow-empty", "-m", name], { env });
    return runGit(root, ["rev-parse", "HEAD"]);
  };
  const newer = async (problem: string, ...approved: string[]) => [
    ...(await readProblemAnswers(root, [{ problem, approved, result: null }])).newer,
  ];
  const commits = { base: "", found: "", fix: "", early: "", late: "", same: "" };

  beforeAll(async () => {
    root = await mkdtemp(resolve(tmpdir(), "lervo-problem-answers-"));
    await runGit(root, ["init", "-q", "-b", "main"]);
    // The clock of the base commit was an hour ahead, so its time is later than its child's.
    commits.base = await commit("base", null, 3_600);
    commits.found = await commit("found", commits.base, 0);
    commits.fix = await commit("fix", commits.found, -60);
    commits.early = await commit("early", commits.base, -60);
    commits.late = await commit("late", commits.base, 60);
    commits.same = await commit("same", commits.base, 0);
    return () => rm(root, { recursive: true, force: true });
  });

  it("counts a commit that has the problem's in its history, whatever its time", async () => {
    const { found, fix } = commits;
    expect(await newer(found, fix)).toEqual([approvedSinceKey(found, fix)]);
  });

  it("counts a commit that parted from the problem's only when it was committed later", async () => {
    const { found, early, same, late } = commits;
    expect(await newer(found, late)).toEqual([approvedSinceKey(found, late)]);
    expect(await newer(found, early, same)).toEqual([]);
  });

  it("never counts a commit from before the problem's, also when its time is later", async () => {
    expect(await newer(commits.found, commits.base)).toEqual([]);
  });

  it("counts nothing for a commit Git cannot read, and for no repository", async () => {
    const { found, fix } = commits;
    const gone = "d".repeat(40);
    expect([await newer(found, gone), await newer(gone, fix), await newer("HEAD~1", fix)]).toEqual([
      [],
      [],
      [],
    ]);
    const empty = await mkdtemp(resolve(tmpdir(), "lervo-problem-answers-none-"));
    onTestFinished(() => rm(empty, { recursive: true, force: true }));
    const answers = await readProblemAnswers(empty, [
      { problem: found, approved: [fix], result: fix },
    ]);
    expect([answers.newer.size, answers.landed.covering.size]).toEqual([0, 1]);
    expect(answers.landed.covering.get(fix)).toEqual([]);
  });

  it("reads what the work's result landed when no approval is newer", async () => {
    const { base, found, early, late } = commits;
    await runGit(root, ["checkout", "-q", "--detach", base]);
    const who = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
    await runGit(root, [...who, "merge", "-q", "--no-ff", "-m", "landed", early]);
    const result = await runGit(root, ["rev-parse", "HEAD"]);
    const read = (approved: string) =>
      readProblemAnswers(root, [{ problem: found, approved: [approved], result }]);
    expect((await read(early)).landed.covering.get(result)).toContain(early);
    expect((await read(late)).landed.covering.size).toBe(0);
  });
});
