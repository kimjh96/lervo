import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { type WorkRecord } from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { io, launchSession, useSessionFixture } from "./agent-session-fixture.js";

import { given, inWorktree, party, ROOT, type Own, type Setup } from "./work-command-fixture.js";

useSessionFixture();

/** Orin gives a commit, and Juno sends it back; whose move it is then. */
function giver(at: Setup, record: WorkRecord) {
  return async (commit: string) => {
    const done = await at.run(at.orin, "done", record.itemId, "--commit", commit);
    expect(done.code, done.text).toBe(0);
    const back = await at.run(at.juno, "return", record.itemId, "--reason", "Not yet");
    expect(back.code, back.text).toBe(0);
    return back.record!.with;
  };
}

/** What a worker may give again that holds nothing new. */
const NOTHING_NEW: readonly [string, (own: Own) => Promise<string>][] = [
  ["an earlier commit", async ({ git }: Own) => git("rev-parse", "HEAD~1")],
  [
    "an empty commit",
    async ({ git }: Own) => {
      await git("commit", "-q", "--allow-empty", "-m", "empty");
      return git("rev-parse", "HEAD");
    },
  ],
  [
    "the same files in a reworded commit",
    async ({ git }: Own) => {
      await git("commit", "-q", "--amend", "-m", "reworded");
      return git("rev-parse", "HEAD");
    },
  ],
  [
    "a change taken back and made again",
    async ({ git, commit }: Own) => {
      await git("revert", "--no-edit", "HEAD");
      return commit("second");
    },
  ],
  ["another's commit", async ({ others }: Own) => others("theirs")],
  ["another's older commit", async ({ git }: Own) => git("rev-parse", "main")],
  [
    "a merge of another's work",
    async ({ git, others }: Own) => {
      await others("theirs");
      await git("merge", "-q", "--no-edit", "main");
      return git("rev-parse", "HEAD");
    },
  ],
];

describe("lervo work (ADR-0700)", () => {
  it("sends a result back without end only while each result is really new", async () => {
    await inWorktree(async (at, { commit }) => {
      const record = await given(at);
      const give = giver(at, record);
      expect(await give(await commit("first"))).toEqual(party(at.orin));
      expect(await give(await commit("second"))).toEqual(party(at.orin));
      const third = await commit("third");
      expect(await give(third)).toEqual(party(at.orin));
      // The same one again is not new, so it goes one step up.
      expect(await give(third)).toEqual({ kind: "owner" });
    });
  });

  it.each([
    ["names the fix's commit, and stays with the worker", true],
    ["names no commit, and stays with the worker too (ADR-0905)", false],
  ])("sends a result back a second time that %s", async (_what, named) => {
    await inWorktree(async (at, { commit }) => {
      const record = await given(at);
      const give = giver(at, record);
      expect(await give(await commit("first"))).toEqual(party(at.orin));
      // The fix is committed, but the result that follows names no commit.
      const fix = await commit("fix");
      const done = await at.run(at.orin, "done", record.itemId);
      expect(done.code, done.text).toBe(0);
      const args = named
        ? ["--commit", fix, "--branch", "lervo/session-fixture"]
        : ["--reason", "No"];
      const second = await at.run(at.juno, "return", record.itemId, ...args);
      expect(second, second.text).toMatchObject({ code: 0, record: { with: party(at.orin) } });
    });
  });

  it("sends a new finding without a commit back to its worker, and says why the last goes up", async () => {
    await inWorktree(async (at) => {
      const record = await given(at);
      const back = async () => {
        const done = await at.run(at.orin, "done", record.itemId);
        expect(done.code, done.text).toBe(0);
        return at.run(at.juno, "return", record.itemId, "--reason", "Not yet");
      };
      for (let round = 0; round < 3; round += 1)
        expect(await back()).toMatchObject({ code: 0, record: { with: party(at.orin) } });
      const up = await back();
      expect(up, up.text).toMatchObject({ code: 0, record: { with: { kind: "owner" } } });
    });
  });

  it("keeps two rounds of a review's problem and fix between reviewer and reviewee (pli_32684804)", async () => {
    await inWorktree(async (at, { commit }) => {
      const hired = io(at.root);
      await runAgentCommand(["hire", "--role", "developer", "--write", "--json"], hired.value);
      const reviewer = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
      // The reviewer works in a worktree of its own, where the reviewee's fixes are not (#1029).
      await launchSession(reviewer, "claude", "lervo/reviewer-fixture");
      await at.owner(at.juno);
      const own = await at.run(
        at.juno,
        "assign",
        "--to",
        at.juno,
        "--title",
        "Write it",
        "--done-when",
        "It is written",
      );
      const review = await at.run(
        at.juno,
        "assign",
        "--to",
        reviewer,
        "--title",
        "Review it",
        "--done-when",
        "A verdict",
        "--reviews",
        own.record!.itemId,
        "--parent",
        ROOT,
      );
      expect(review.code, review.text).toBe(0);
      const reviewId = review.record!.itemId;
      const fixes: string[] = [];
      for (const round of ["first fix", "second fix"]) {
        const problem = await at.run(reviewer, "done", reviewId, "--problem", `${round} needed`);
        expect(problem.code, problem.text).toBe(0);
        fixes.push(await commit(round));
        const back = await at.run(at.juno, "return", reviewId, "--commit", fixes.at(-1)!);
        expect(back, back.text).toMatchObject({ code: 0, record: { with: party(reviewer) } });
      }
      // The same fix named again is nothing new: it is refused, and a send-back without it takes
      // the reviewer's new verdict, which has no commit, back to the reviewer (ADR-0905).
      expect((await at.run(reviewer, "done", reviewId, "--problem", "Still wrong")).code).toBe(0);
      const again = await at.run(at.juno, "return", reviewId, "--commit", fixes.at(-1)!);
      expect(again, again.text).toMatchObject({ code: 1, error: { code: "work_commit_not_new" } });
      const back = await at.run(at.juno, "return", reviewId, "--reason", "It is fixed");
      expect(back, back.text).toMatchObject({ code: 0, record: { with: party(reviewer) } });
    });
  });

  it("keeps the fix a review made without --reviews is sent back with (pli_db455d08)", async () => {
    // Noel sent Orin's review of #1260 back twice with his fix; the reviewer was taken for its
    // author, its worktree held no such commit, and the fix was dropped without a word.
    await inWorktree(async (at, { commit }) => {
      const hired = io(at.root);
      await runAgentCommand(["hire", "--role", "developer", "--write", "--json"], hired.value);
      const reviewer = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
      await launchSession(reviewer, "claude", "lervo/reviewer-fixture");
      await at.owner(at.juno);
      const review = await at.run(
        at.juno,
        "assign",
        "--to",
        reviewer,
        "--title",
        "Review #1260",
        "--done-when",
        "A verdict",
        "--parent",
        ROOT,
      );
      expect(review.code, review.text).toBe(0);
      const reviewId = review.record!.itemId;
      const fixes: string[] = [];
      for (const round of ["first fix", "second fix"]) {
        const problem = await at.run(reviewer, "done", reviewId, "--problem", `${round} needed`);
        expect(problem.code, problem.text).toBe(0);
        fixes.push(await commit(round));
        const back = await at.run(at.juno, "return", reviewId, "--commit", fixes.at(-1)!);
        expect(back, back.text).toMatchObject({ code: 0, record: { with: party(reviewer) } });
        const records = await at.store((storage) => readWorkLedger(storage).records);
        expect(records.get(reviewId)?.sentBack?.commit).toBe(fixes.at(-1));
      }
      // The same fix named again is refused with the reason, and the record stays where it was.
      expect((await at.run(reviewer, "done", reviewId, "--problem", "Still wrong")).code).toBe(0);
      const again = await at.run(at.juno, "return", reviewId, "--commit", fixes.at(-1)!);
      expect(again, again.text).toMatchObject({ code: 1, error: { code: "work_commit_not_new" } });
      expect(again.text).toContain("not a new fix");
      const records = await at.store((storage) => readWorkLedger(storage).records);
      expect(records.get(reviewId)?.sentBack?.commit).toBe(fixes.at(-1));
    });
  });

  it("checks the commit a return names, and counts only a new one", async () => {
    await inWorktree(async (at, { commit, git }) => {
      const record = await given(at);
      const give = giver(at, record);
      const first = await commit("first");
      expect(await give(first)).toEqual(party(at.orin));
      await commit("fix");
      await at.run(at.orin, "done", record.itemId);
      const unknown = await at.run(at.juno, "return", record.itemId, "--commit", "f".repeat(40));
      expect(unknown).toMatchObject({ code: 1, error: { code: "work_commit_unknown" } });
      const elsewhere = await at.run(
        at.juno,
        "return",
        record.itemId,
        "--commit",
        await git("rev-parse", "HEAD"),
        "--branch",
        "main",
      );
      expect(elsewhere).toMatchObject({ code: 1, error: { code: "work_branch_without_commit" } });
      // The earlier result's commit is nothing new, so naming it is refused with the reason.
      const old = await at.run(at.juno, "return", record.itemId, "--commit", first);
      expect(old, old.text).toMatchObject({ code: 1, error: { code: "work_commit_not_new" } });
    });
  });

  it.each(NOTHING_NEW)("does not take %s for something new", async (_what, made) => {
    await inWorktree(async (at, own) => {
      await own.others("before");
      const record = await given(at);
      const give = giver(at, record);
      for (const text of ["first", "second"])
        expect(await give(await own.commit(text))).toEqual(party(at.orin));
      expect(await give(await made(own))).toEqual({ kind: "owner" });
    });
  });

  it.each(NOTHING_NEW)(
    "does not take %s for something new when the return names it",
    async (_what, made) => {
      await inWorktree(async (at, own) => {
        await own.others("before");
        const record = await given(at);
        const give = giver(at, record);
        expect(await give(await own.commit("first"))).toEqual(party(at.orin));
        // From here the results name no commit; the one sending them back names it.
        const done = async () => {
          const result = await at.run(at.orin, "done", record.itemId);
          expect(result.code, result.text).toBe(0);
        };
        await done();
        const second = await own.commit("second");
        const back = await at.run(at.juno, "return", record.itemId, "--commit", second);
        expect(back, back.text).toMatchObject({ code: 0, record: { with: party(at.orin) } });
        await done();
        // A named commit that is nothing new is refused, never dropped (pli_5e9065ab).
        const refused = await at.run(at.juno, "return", record.itemId, "--commit", await made(own));
        expect(refused, refused.text).toMatchObject({
          code: 1,
          error: { code: "work_commit_not_new" },
        });
        // Sent back without it, the worker's new result, which names no commit, goes to it again.
        const again = await at.run(at.juno, "return", record.itemId, "--reason", "Not yet");
        expect(again, again.text).toMatchObject({ code: 0, record: { with: party(at.orin) } });
      });
    },
  );

  it("takes a merge whose conflict the worker resolved as the fix a return names (pli_4b5dfd7e)", async () => {
    await inWorktree(async (at, own) => {
      const record = await given(at);
      expect(await giver(at, record)(await own.commit("first"))).toEqual(party(at.orin));
      const done = await at.run(at.orin, "done", record.itemId);
      expect(done.code, done.text).toBe(0);
      // Main changes the same file, so merging it stops at a conflict the worker resolves.
      await writeFile(resolve(at.root, "own.txt"), "theirs");
      await at.git("add", ".");
      await at.git("commit", "-q", "-m", "theirs");
      await own.git("merge", "-q", "--no-commit", "main").catch(() => undefined);
      const merge = await own.commit("both");
      expect(await own.git("log", "-g", "-n1", "--format=%gs")).toMatch(/^commit \(merge\):/u);
      const back = await at.run(at.juno, "return", record.itemId, "--commit", merge);
      expect(back, back.text).toMatchObject({ code: 0, record: { with: party(at.orin) } });
      await at.run(at.orin, "done", record.itemId);
      const again = await at.run(at.juno, "return", record.itemId, "--commit", merge);
      expect(again, again.text).toMatchObject({ code: 1, error: { code: "work_commit_not_new" } });
    });
  });
});
