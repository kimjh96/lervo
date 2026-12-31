import { readFile, realpath, rm, writeFile } from "node:fs/promises";

import {
  firstWrittenRecord,
  type WrittenCommit,
  type WrittenRecord,
} from "@lervo/repository-knowledge-runtime";
import { describe, expect, it, vi } from "vitest";

import { commitsMadeSince } from "../src/written-commit-files.js";
import { unjudgedCommits } from "../src/written-unjudged-commits.js";
import { git } from "./knowledge-store-fixture.js";
import {
  commit,
  removedAfterTest,
  repository,
  useWrittenBreaksHome,
} from "./written-breaks-fixture.js";

vi.mock("../src/written-commit-files.js", { spy: true });
useWrittenBreaksHome();
const LONG_AGO = new Date(0);
const headOf = (root: string) => git(root, "rev-parse", "HEAD").trim();

/** A repository with another worktree, and one commit made in each after `held` was judged there. */
async function twoCheckouts() {
  const root = await repository();
  await commit(root, "held();");
  const held = headOf(root);
  const other = `${root}-other`;
  removedAfterTest(other);
  git(root, "worktree", "add", "--quiet", "-b", "next", other);
  await commit(root, "here();");
  await commit(other, "there();");
  const before = git(root, "reflog", "show", "--format=%H%x00%gs", "HEAD")
    .split("\n")
    .filter((line) => /\0commit/u.test(line) && !line.startsWith(headOf(root)))
    .map((line) => line.split("\0")[0]!);
  return { root, other, held, before };
}
const recordOf = (checkout: string, hashes: readonly string[], seenAt = new Date()) =>
  firstWrittenRecord(
    checkout,
    "head",
    seenAt,
    hashes.map((hash): Pick<WrittenCommit, "hash" | "previous" | "branch"> => ({
      hash,
      previous: null,
      branch: null,
    })),
  );

describe("the commits no check of committed text looked at (ADR-1156)", () => {
  it("counts those no record holds, in every checkout", async () => {
    const { root, other, before } = await twoCheckouts();
    const count = (records: WrittenRecord[], since = LONG_AGO) =>
      unjudgedCommits(root, records, since);
    expect(await count([recordOf(root, before)])).toEqual({ commits: 2, checkouts: 2, unread: 0 });
    const all = [recordOf(root, [...before, headOf(root)]), recordOf(other, [headOf(other)])];
    expect(await count(all)).toEqual({ commits: 0, checkouts: 0, unread: 0 });
    const later = new Date(Date.now() + 60_000);
    expect(await count([], later)).toEqual({ commits: 0, checkouts: 0, unread: 0 });
  });

  it("asks Git nothing of a checkout whose HEAD did not move in the period", async () => {
    const { root, other } = await twoCheckouts();
    const log = git(other, "rev-parse", "--path-format=absolute", "--git-path", "logs/HEAD").trim();
    const steps = await readFile(log, "utf8");
    // As Git's upkeep does, which writes the file anew and moves no HEAD.
    await writeFile(log, steps.replaceAll(/> \d+ /gu, "> 1000000000 "));
    const since = new Date(Date.now() - 3_600_000);
    const asked = vi.mocked(commitsMadeSince).mockClear();
    expect((await unjudgedCommits(root, [], since))?.checkouts).toBe(1);
    expect(asked.mock.calls.map(([checkout]) => checkout)).not.toContain(await realpath(other));
  });

  it("leaves out what a full record dropped, which its own count holds", async () => {
    const { root, other } = await twoCheckouts();
    const kept = recordOf(root, [headOf(root)], new Date(Date.now() + 60_000));
    const newestAt = kept.updatedAt;
    const dropped = { commits: 3, breaks: 0, untold: 0, newestAt };
    const records = [{ ...kept, dropped }, recordOf(other, [headOf(other)])];
    expect((await unjudgedCommits(root, records, LONG_AGO))?.commits).toBe(0);
    expect((await unjudgedCommits(root, [kept, records[1]!], LONG_AGO))?.commits).toBeGreaterThan(
      0,
    );
  });

  it("counts a checkout whose log cannot be read apart, and says when none can be listed", async () => {
    const { root, other } = await twoCheckouts();
    await rm(other, { recursive: true });
    expect(await unjudgedCommits(root, [], LONG_AGO)).toMatchObject({ checkouts: 1, unread: 1 });
    await rm(`${root}/.git`, { recursive: true });
    expect(await unjudgedCommits(root, [], LONG_AGO)).toBeNull();
  });
});
