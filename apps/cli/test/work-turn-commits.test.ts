import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  committedFilesSince,
  turnCommits,
  turnCommitsUnknownLine,
} from "../src/work-turn-commits.js";

const execute = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-commits-"));
  roots.push(root);
  const git = async (...args: string[]) =>
    (
      await execute("git", [
        "-C",
        root,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        ...args,
      ])
    ).stdout;
  await git("init", "-q", "-b", "main");
  const commit = async (file: string, message: string) => {
    await writeFile(resolve(root, file), message);
    await git("add", file);
    await git("commit", "-q", "-m", message);
  };
  await commit("first", "first");
  return { root, git, commit };
}
const soon = () => Math.floor(Date.now() / 1000) * 1000;

describe("a commit that changes files (ADR-0700)", () => {
  it("counts the agent's own commit and nothing from before", async () => {
    const { root, commit } = await repository();
    expect(await committedFilesSince(root, Date.now() + 2_000)).toBe(false);
    const since = soon();
    await commit("second", "second");
    expect(await committedFilesSince(root, since)).toBe(true);
  });

  it("does not count an empty commit", async () => {
    const { root, git } = await repository();
    await new Promise((settle) => setTimeout(settle, 1_100));
    const since = soon();
    await git("commit", "-q", "--allow-empty", "-m", "empty");
    expect(await committedFilesSince(root, since)).toBe(false);
  });

  it("does not count a merge, or commits that came with one", async () => {
    const { root, git, commit } = await repository();
    await git("checkout", "-q", "-b", "other");
    await commit("other", "other");
    await git("checkout", "-q", "main");
    await commit("mine", "mine");
    await new Promise((settle) => setTimeout(settle, 1_100));
    const since = soon();
    await git("merge", "-q", "--no-edit", "other");
    expect(await committedFilesSince(root, since)).toBe(false);
  });

  it("says nothing, not nothing committed, when Git cannot be read (pli_16a8adf0)", async () => {
    const { root } = await repository();
    expect(await committedFilesSince(resolve(root, "missing"), soon())).toBeNull();
  });

  it("says nothing when Git cannot list what a commit of its own changed (Orin, pli_b3d62b3b)", async () => {
    const { root, git, commit } = await repository();
    await new Promise((settle) => setTimeout(settle, 1_100));
    const since = soon();
    await commit("second", "second");
    // The reflog still names the commit; its tree is gone, so diff-tree fails on it.
    const tree = (await git("rev-parse", "HEAD^{tree}")).trim();
    await rm(resolve(root, ".git", "objects", tree.slice(0, 2), tree.slice(2)));
    expect(await committedFilesSince(root, since)).toBeNull();
  });
});

describe("what a turn committed, by its session's worktree (pli_16a8adf0)", () => {
  it("reads the worktree the lookup finds", async () => {
    const { root, commit } = await repository();
    const since = soon();
    await commit("second", "second");
    const looked: string[] = [];
    const lookup = async (sessionId: string) => (looked.push(sessionId), root);
    expect(await turnCommits(lookup, "session-a", since)).toBe(true);
    expect(await turnCommits(lookup, "session-a", Date.now() + 2_000)).toBe(false);
    expect(looked).toEqual(["session-a", "session-a"]);
  });

  it("answers unknown, not nothing committed, when nobody saw the turn begin (pli_8fc41267)", async () => {
    const { root, commit } = await repository();
    await commit("second", "second");
    expect(await turnCommits(async () => root, "session-a", null)).toEqual({
      unknown: "start_unseen",
    });
  });

  it("answers unknown when the lookup finds no worktree", async () => {
    expect(await turnCommits(async () => null, "session-a", soon())).toEqual({
      unknown: "no_worktree",
    });
  });

  it("answers unknown when the lookup fails", async () => {
    const thrown = new Error("the repository registry cannot be read");
    const failing = async (): Promise<string | null> => {
      throw thrown;
    };
    expect(await turnCommits(failing, "session-a", soon())).toEqual({
      unknown: "worktree_unreadable",
      error: thrown,
    });
  });

  it("answers unknown when the worktree's Git cannot be read", async () => {
    const { root } = await repository();
    const gone = async () => resolve(root, "missing");
    expect(await turnCommits(gone, "session-a", soon())).toEqual({ unknown: "git_unreadable" });
  });
});

describe("turnCommitsUnknownLine", () => {
  it("names why, the record, the agent, and the session, never the session ID", () => {
    expect(
      turnCommitsUnknownLine({
        itemId: "pli_a",
        agentId: "agt_haru",
        session: "digest-a",
        reason: "no_worktree",
      }),
    ).toBe(
      "work_turn_commits_unknown reason=no_worktree item=pli_a agent=agt_haru session=digest-a",
    );
    expect(
      turnCommitsUnknownLine({
        itemId: null,
        agentId: "agt_haru",
        session: null,
        reason: "git_unreadable",
      }),
    ).toBe("work_turn_commits_unknown reason=git_unreadable item=none agent=agt_haru session=none");
  });

  it("says what the failed lookup threw", () => {
    const error = Object.assign(new Error("/private/registry.json"), { code: "EACCES" });
    const line = turnCommitsUnknownLine({
      itemId: "pli_a",
      agentId: "agt_haru",
      session: "digest-a",
      reason: "worktree_unreadable",
      error,
    });
    expect(line).toMatch(
      /^work_turn_commits_unknown reason=worktree_unreadable item=pli_a agent=agt_haru session=digest-a error=Error:EACCES/u,
    );
    expect(line).not.toContain("/private/registry.json");
  });
});
