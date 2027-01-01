import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { useSessionFixture } from "./agent-session-fixture.js";

import { given, ROOT, setup, type Setup } from "./work-command-fixture.js";

useSessionFixture();

/** When set, runs once just before Git is next asked what merges land, as another command would. */
const beforeLanded = vi.hoisted(() => ({ run: null as (() => Promise<void>) | null }));
vi.mock("../src/work-landed.js", async (original) => {
  const actual = await original<typeof import("../src/work-landed.js")>();
  return {
    ...actual,
    landedBy: async (...args: Parameters<typeof actual.landedBy>) => {
      const run = beforeLanded.run;
      beforeLanded.run = null;
      await run?.();
      return actual.landedBy(...args);
    },
  };
});

describe("lervo work (ADR-0700)", () => {
  // pli_9d2c82ed: #1112 was approved at its head, took main twice, and landed by a merge commit.
  describe("a merge commit that lands an approved head with main merged on top", () => {
    /** Juno's own work, reviewed by Orin, who approves its head on branch `feature`. */
    async function approvedHead() {
      const at = await setup();
      await at.owner(at.juno);
      const ask = ["--title", "Write it", "--done-when", "It is written"];
      const own = await at.run(at.juno, "assign", "--to", at.juno, ...ask);
      expect(own.code, own.text).toBe(0);
      const reviews = await at.run(
        at.juno,
        ...["assign", "--to", at.orin, "--title", "Review it", "--done-when", "A verdict"],
        ...["--reviews", own.record!.itemId, "--parent", ROOT],
      );
      expect(reviews.code, reviews.text).toBe(0);
      await at.git("checkout", "-q", "-b", "feature");
      const approved = await at.committed("a\nb\nc\n");
      await at.turn(at.orin, reviews.record!);
      expect((await at.run(at.orin, "done", "--approve", "--commit", approved)).code).toBe(0);
      await at.turn(at.juno, own.record!);
      /** A commit on main, then back on the feature branch. */
      const onMain = async (file: string, text: string) => {
        await at.git("checkout", "-q", "main");
        await writeFile(resolve(at.root, file), text);
        await at.git("add", ".");
        await at.git("commit", "-q", "-m", `main: ${file}`);
        await at.git("checkout", "-q", "feature");
      };
      const land = async () => {
        await at.git("checkout", "-q", "main");
        await at.git("merge", "-q", "--no-ff", "-m", "Merge pull request", "feature");
        return at.git("rev-parse", "HEAD");
      };
      return { at, onMain, land };
    }

    it("closes the work when each merge of main is Git's own merge", async () => {
      const { at, onMain, land } = await approvedHead();
      await onMain("other.txt", "theirs");
      await at.git("merge", "-q", "--no-edit", "main");
      await onMain("more.txt", "more");
      await at.git("merge", "-q", "--no-edit", "main");
      await onMain("last.txt", "last");
      expect(await at.run(at.juno, "done", "--commit", await land())).toMatchObject({
        code: 0,
        record: { state: "done" },
      });
    });

    it("refuses, naming the merge and its code, when a conflict was resolved by hand", async () => {
      const { at, onMain, land } = await approvedHead();
      await onMain("work.txt", "a\nb\nZ\n");
      await at.git("merge", "-q", "--no-edit", "main").catch(() => "");
      await writeFile(resolve(at.root, "work.txt"), "a\nb\nc and Z\n");
      await at.git("commit", "-q", "-am", "resolved by hand");
      const resolved = await at.git("rev-parse", "HEAD");
      const refused = await at.run(at.juno, "done", "--commit", await land());
      expect(refused).toMatchObject({
        code: 1,
        error: {
          code: "work_not_approved",
          merges: [{ merge: resolved, code: "merge_resolved_by_hand" }],
        },
      });
      expect(refused.error!.message).toContain(`merge ${resolved}`);
      expect(refused.error!.message).toContain("(merge_resolved_by_hand)");
    });

    // pli_1366198f: #1124's own result, the merge `0b65e6a4b` of the approved `85c733953`, was
    // refused when its requester took it, because only a named --commit reached Git.
    it("lets the requester take a result whose merge commit lands the approved head", async () => {
      const at = await setup();
      const work = await given(at);
      const review = await at.run(
        at.juno,
        ...["assign", "--to", at.juno, "--title", "Review it", "--done-when", "A verdict"],
        ...["--reviews", work.itemId, "--parent", ROOT],
      );
      expect(review.code, review.text).toBe(0);
      await at.git("checkout", "-q", "-b", "feature");
      const approved = await at.committed("reviewed");
      const verdict = ["done", review.record!.itemId, "--approve", "--commit", approved];
      expect((await at.run(at.juno, ...verdict)).code).toBe(0);
      await at.git("checkout", "-q", "main");
      await at.git("merge", "-q", "--no-ff", "-m", "Merge pull request", "feature");
      const merge = await at.git("rev-parse", "HEAD");
      const result = await at.run(at.orin, "done", work.itemId, "--commit", merge);
      expect(result.code, result.text).toBe(0);
      const taken = await at.run(at.juno, "done", work.itemId);
      expect(taken, taken.text).toMatchObject({
        code: 0,
        record: { itemId: work.itemId, state: "done", result: { commit: merge } },
      });
    });

    /** A merge of `branch` into the checkout that adds a file Git's own merge would not. */
    async function mergeWithExtra(at: Setup, branch: string, extra: string): Promise<string> {
      await at.git("merge", "-q", "--no-ff", "--no-commit", branch);
      await writeFile(resolve(at.root, extra), "slipped in");
      await at.git("add", ".");
      await at.git("commit", "-q", "--no-edit");
      return at.git("rev-parse", "HEAD");
    }

    /**
     * Orin's work for Juno, whose head Juno's review approved, then took main by a merge with an
     * added change, and landed by a clean merge commit that Orin gives as its result.
     */
    async function heldWithChangedUpdate() {
      const at = await setup();
      const work = await given(at);
      const review = await at.run(
        at.juno,
        ...["assign", "--to", at.juno, "--title", "Review it", "--done-when", "A verdict"],
        ...["--reviews", work.itemId, "--parent", ROOT],
      );
      expect(review.code, review.text).toBe(0);
      await at.git("checkout", "-q", "-b", "feature");
      const approved = await at.committed("reviewed");
      const verdict = ["done", review.record!.itemId, "--approve", "--commit", approved];
      expect((await at.run(at.juno, ...verdict)).code).toBe(0);
      await at.git("checkout", "-q", "main");
      await writeFile(resolve(at.root, "other.txt"), "theirs");
      await at.git("add", ".");
      await at.git("commit", "-q", "-m", "main moves");
      await at.git("checkout", "-q", "feature");
      const update = await mergeWithExtra(at, "main", "unreviewed.txt");
      await at.git("checkout", "-q", "main");
      await at.git("merge", "-q", "--no-ff", "-m", "Merge pull request", "feature");
      const landed = await at.git("rev-parse", "HEAD");
      const result = await at.run(at.orin, "done", work.itemId, "--commit", landed);
      expect(result.code, result.text).toBe(0);
      return { at, work, update };
    }

    // pli_9b0f6c60 (Bora on 44c7f7e1f): the take #1165 fixed says why it is refused (rule_71ba2fb3).
    it("names the held result's merge when its requester's take is refused", async () => {
      const { at, work, update } = await heldWithChangedUpdate();
      const refused = await at.run(at.juno, "done", work.itemId);
      expect(refused).toMatchObject({
        code: 1,
        error: {
          code: "work_not_approved",
          merges: [{ merge: update, code: "merge_resolved_by_hand" }],
        },
      });
      expect(refused.error!.message).toContain("(merge_resolved_by_hand)");
    });

    // Bora on d0ecbe70b: a result given while Git read the old one starts the take over, so its
    // refusal names the merge of the result the rules judged.
    it("reads again a result given while Git read the one before", async () => {
      const { at, work } = await heldWithChangedUpdate();
      await at.git("checkout", "-q", "-b", "second");
      await writeFile(resolve(at.root, "second.txt"), "second");
      await at.git("add", ".");
      await at.git("commit", "-q", "-m", "second");
      await at.git("checkout", "-q", "main");
      const again = await mergeWithExtra(at, "second", "second-extra.txt");
      beforeLanded.run = async () => {
        const back = await at.run(at.juno, "return", work.itemId, "--reason", "Not yet");
        expect(back.code, back.text).toBe(0);
        const given = await at.run(at.orin, "done", work.itemId, "--commit", again);
        expect(given.code, given.text).toBe(0);
      };
      const refused = await at.run(at.juno, "done", work.itemId);
      expect(beforeLanded.run).toBeNull();
      expect(refused).toMatchObject({
        code: 1,
        error: {
          code: "work_not_approved",
          merges: [{ merge: again, code: "merge_resolved_by_hand" }],
        },
      });
    });

    // pli_9b0f6c60 (Bora on 48cd7b006): a refusal names only the misses of the commits it judged.
    it("names in each refusal only the merges of the commits it judged", async () => {
      const { at, work, update } = await heldWithChangedUpdate();
      // Juno ends its own record with a merge of its own that Git would not count either.
      await at.git("checkout", "-q", "-b", "side");
      await writeFile(resolve(at.root, "side.txt"), "side");
      await at.git("add", ".");
      await at.git("commit", "-q", "-m", "side");
      await at.git("checkout", "-q", "main");
      const own = await mergeWithExtra(at, "side", "own-extra.txt");
      const refused = await at.run(at.juno, "done", ROOT, "--commit", own);
      expect(refused).toMatchObject({
        code: 1,
        error: {
          code: "work_result_unapproved",
          involves: [work.itemId],
          merges: [{ merge: update, code: "merge_resolved_by_hand" }],
        },
      });
      expect(refused.error!.message).not.toContain(own);
    });
  });
});
