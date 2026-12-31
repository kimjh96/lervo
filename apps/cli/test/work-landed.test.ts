import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_BRANCH_ANSWERS_KEPT,
  DefaultBranchAnswers,
} from "../src/work-default-branch-answers.js";
import { DEFAULT_TRACKING_REF } from "../src/work-default-branch.js";
import { LandedJudgments } from "../src/work-landed-judgments.js";
import { landedBy, landedFollows, type LandedKept, onDefaultBranch } from "../src/work-landed.js";

/** What the code under test asked Git, by subcommand. */
const asked = vi.hoisted(() => [] as string[]);
/** A Git call to fail once, as a stopped Git does: no exit code, so no answer. */
const failOnce = vi.hoisted(() => ({
  next: null as ((args: readonly string[]) => boolean) | null,
}));
vi.mock("../src/workspace-base-git.js", async (original) => {
  const git = await original<typeof import("../src/workspace-base-git.js")>();
  return {
    ...git,
    runGit: (...call: Parameters<typeof git.runGit>) => {
      asked.push(call[1][0]!);
      if (failOnce.next?.(call[1]) === true) {
        failOnce.next = null;
        return Promise.reject(new git.GitRunError(null, "git was stopped"));
      }
      return git.runGit(...call);
    },
  };
});

const execute = promisify(execFile);
let base = "";
/** The main checkout, where the target branch `main` lands work. */
let root = "";
/** The worker's own worktree, on branch `own`. */
let own = "";

const gitIn = async (directory: string, ...args: string[]) => {
  const who = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
  return (await execute("git", ["-C", directory, ...who, ...args])).stdout.trim();
};

async function commitIn(directory: string, text: string, file = "file.txt"): Promise<string> {
  await writeFile(resolve(directory, file), text);
  await gitIn(directory, "add", ".");
  await gitIn(directory, "commit", "-q", "-m", text);
  return gitIn(directory, "rev-parse", "HEAD");
}

/** `main` lands `own` with a merge commit, as a pull request merge does. */
async function land(): Promise<string> {
  await gitIn(root, "merge", "-q", "--no-ff", "-m", "land", "own");
  return gitIn(root, "rev-parse", "HEAD");
}

/** The worker merges `main` into its branch, as a pull request's update does. */
const mergeMain = () => gitIn(own, "merge", "-q", "--no-edit", "main");

beforeEach(async () => {
  base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-work-landed-")));
  root = resolve(base, "main");
  own = resolve(base, "own");
  await execute("git", ["init", "-q", "-b", "main", root]);
  await commitIn(root, "a\nb\nc\n");
  await gitIn(root, "worktree", "add", "-q", "-b", "own", own);
});
afterEach(async () => {
  failOnce.next = null;
  await rm(base, { recursive: true, force: true });
});

describe("what a result's merge commit landed (pli_a5c467f2)", () => {
  it("is the commits it merged in, and nothing for any other commit", async () => {
    const approved = await commitIn(own, "reviewed", "own.txt");
    const before = await commitIn(root, "on main");
    const merge = await land();
    const read = await landedBy(root, [
      { commit: merge },
      { commit: before },
      { commit: approved },
      { commit: null },
      { commit: "f".repeat(40) },
      { commit: "--all" },
    ]);
    expect([...read.landed.covering]).toEqual([[merge, [approved]]]);
    expect([...read.misses]).toEqual([]);
  });
});

// pli_9d2c82ed: #1112 was approved at its head, then took main twice before it landed.
describe("a merge that lands an approved head with only main merged on top (pli_9d2c82ed)", () => {
  it("lands the approved head through each clean merge of main", async () => {
    const approved = await commitIn(own, "A\nb\nc\n");
    await commitIn(root, "a\nb\nC\n");
    await mergeMain();
    const first = await gitIn(own, "rev-parse", "HEAD");
    await commitIn(root, "elsewhere", "other.txt");
    await mergeMain();
    const second = await gitIn(own, "rev-parse", "HEAD");
    await commitIn(root, "more", "more.txt");
    const merge = await land();
    const read = await landedBy(root, [{ commit: merge }]);
    expect(read.landed.covering.get(merge)).toEqual([second, first, approved]);
    expect([...read.misses]).toEqual([]);
  });

  it("stops at a merge whose conflict was resolved by hand, and says so", async () => {
    const approved = await commitIn(own, "A\nb\nc\n");
    await commitIn(root, "Z\nb\nc\n");
    await gitIn(own, "merge", "-q", "--no-edit", "main").catch(() => "");
    await writeFile(resolve(own, "file.txt"), "AZ\nb\nc\n");
    await gitIn(own, "commit", "-q", "-am", "resolved by hand");
    const resolved = await gitIn(own, "rev-parse", "HEAD");
    const merge = await land();
    const read = await landedBy(root, [{ commit: merge }]);
    expect(read.landed.covering.get(merge)).toEqual([resolved]);
    expect(read.landed.covering.get(merge)).not.toContain(approved);
    expect(read.misses.get(merge)).toEqual([{ merge: resolved, code: "merge_resolved_by_hand" }]);
  });

  it("stops at a clean merge that brings more than Git's own merge gives", async () => {
    const approved = await commitIn(own, "A\nb\nc\n");
    await commitIn(root, "elsewhere", "other.txt");
    await gitIn(own, "merge", "-q", "--no-commit", "main");
    await writeFile(resolve(own, "unreviewed.txt"), "slipped in");
    await gitIn(own, "add", ".");
    await gitIn(own, "commit", "-q", "--no-edit");
    const merge = await land();
    const read = await landedBy(root, [{ commit: merge }]);
    expect(read.landed.covering.get(merge)).not.toContain(approved);
    expect(read.misses.get(merge)).toEqual([
      { merge: expect.any(String), code: "merge_resolved_by_hand" },
    ]);
  });

  it("stops at a merge of work that is not on the target branch", async () => {
    const approved = await commitIn(own, "A\nb\nc\n");
    await gitIn(root, "branch", "side");
    const side = resolve(base, "side");
    await gitIn(root, "worktree", "add", "-q", side, "side");
    await commitIn(side, "unreviewed", "side.txt");
    await gitIn(own, "merge", "-q", "--no-edit", "side");
    const merge = await land();
    const read = await landedBy(root, [{ commit: merge }]);
    expect(read.landed.covering.get(merge)).not.toContain(approved);
    expect(read.misses.get(merge)).toEqual([
      { merge: expect.any(String), code: "merge_brings_other_work" },
    ]);
  });

  it("lands nothing from a landing merge resolved by hand", async () => {
    await commitIn(own, "A\nb\nc\n");
    await commitIn(root, "Z\nb\nc\n");
    await gitIn(root, "merge", "-q", "--no-ff", "-m", "land", "own").catch(() => "");
    await writeFile(resolve(root, "file.txt"), "AZ\nb\nc\n");
    await gitIn(root, "commit", "-q", "-am", "land, resolved by hand");
    const merge = await gitIn(root, "rev-parse", "HEAD");
    const read = await landedBy(root, [{ commit: merge }]);
    expect(read.landed.covering.has(merge)).toBe(false);
    expect(read.misses.get(merge)).toEqual([{ merge, code: "merge_resolved_by_hand" }]);
  });

  it("refuses with a reason when Git cannot recompute a merge (rule_71ba2fb3)", async () => {
    const approved = await commitIn(own, "A\nb\nc\n");
    // Both sides changed the file, so merging again must read main's content of it.
    const theirs = await commitIn(root, "a\nb\nC\n");
    await mergeMain();
    const merged = await gitIn(own, "rev-parse", "HEAD");
    const merge = await land();
    const blob = await gitIn(root, "rev-parse", `${theirs}:file.txt`);
    await unlink(resolve(root, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
    const read = await landedBy(root, [{ commit: merge }]);
    expect(read.landed.covering.get(merge) ?? []).not.toContain(approved);
    expect(read.misses.get(merge)).toContainEqual(
      expect.objectContaining({ code: "merge_unreadable" }),
    );
    expect([merge, merged]).toContain(read.misses.get(merge)![0]!.merge);
  });
});

// pli_2bf49ea0: #1178 was approved at its head, then rebased onto main before it landed, so the
// merge carried copies with new hashes and the approval needed a second review record.
describe("a merge that lands a rebased copy of an approved commit (pli_2bf49ea0)", () => {
  /** Approves a change, rebases it onto a moved `main`, then lets `alter` change the copy. */
  async function rebasedLanding(alter?: (directory: string) => Promise<void>) {
    await writeFile(resolve(own, "image.bin"), Buffer.from([0, 1, 2, 255, 0, 3]));
    const approved = await commitIn(own, "A\nb\nc\n");
    await commitIn(root, "elsewhere", "other.txt");
    await gitIn(own, "rebase", "-q", "main");
    if (alter !== undefined) {
      await alter(own);
      await gitIn(own, "commit", "-q", "-a", "--amend", "--no-edit");
    }
    const copy = await gitIn(own, "rev-parse", "HEAD");
    return { approved, copy, merge: await land() };
  }

  it("counts the approved commit when the copy changes exactly the same lines", async () => {
    const { approved, copy, merge } = await rebasedLanding();
    expect(copy).not.toBe(approved);
    const read = await landedBy(root, [{ commit: merge, approved: [approved] }]);
    expect(read.landed.covering.get(merge)).toEqual([copy, approved]);
    // Without the approved commits to compare, nothing new counts.
    expect((await landedBy(root, [{ commit: merge }])).landed.covering.get(merge)).toEqual([copy]);
  });

  it.each([
    ["one line more", (at: string) => writeFile(resolve(at, "file.txt"), "A\nb\nC\n")],
    ["only a trailing space", (at: string) => writeFile(resolve(at, "file.txt"), "A \nb\nc\n")],
    [
      "only a binary file's bytes",
      (at: string) => writeFile(resolve(at, "image.bin"), Buffer.from([0, 1, 2, 254, 0, 3])),
    ],
  ])("does not count it when the copy changes %s", async (_name, alter) => {
    const { approved, copy, merge } = await rebasedLanding(alter);
    const read = await landedBy(root, [{ commit: merge, approved: [approved] }]);
    expect(read.landed.covering.get(merge)).toEqual([copy]);
  });
});

// pli_7b9dc1e7: #1514 landed 13126c77b, the approved child of the result f4b5c5bb0.
describe("an approved later commit that carries the result (pli_7b9dc1e7)", () => {
  it("counts once main holds it, for a result that is not a merge", async () => {
    const result = await commitIn(own, "A\nb\nc\n");
    const child = await commitIn(own, "A\nB\nc\n");
    const elsewhere = await commitIn(root, "elsewhere", "other.txt");
    expect(
      (await landedBy(root, [{ commit: result, approved: [child] }])).landed.covering.has(result),
    ).toBe(false);
    await land();
    const read = await landedBy(root, [{ commit: result, approved: [child, elsewhere] }]);
    expect([...read.landed.covering]).toEqual([[result, [child]]]);
    expect([...read.misses]).toEqual([]);
  });

  it("does not count it when the result landed without it", async () => {
    const result = await commitIn(own, "A\nb\nc\n");
    await land();
    const child = await commitIn(own, "A\nB\nc\n");
    expect(
      (await landedBy(root, [{ commit: result, approved: [child] }])).landed.covering.has(result),
    ).toBe(false);
  });

  // A result commit gone from this clone, such as an old head after a force push and gc, leaves
  // Git unable to say whether a later commit carries it, so nothing counts as carrying it.
  it("does not count it for a result Git cannot read", async () => {
    await commitIn(own, "A\nb\nc\n");
    const child = await commitIn(own, "A\nB\nc\n");
    await land();
    const missing = "f".repeat(40);
    const read = await landedBy(root, [{ commit: missing, approved: [child] }]);
    expect([...read.landed.covering]).toEqual([]);
  });
});

describe("onDefaultBranch (ADR-0737)", () => {
  it("names the commits main holds, and keeps apart those Git gave no answer for", async () => {
    const work = await commitIn(own, "a\nb\nc\nd\n");
    // `refs/heads/main` answers no for `work`, though `refs/remotes/origin/main` is not there.
    expect(await onDefaultBranch(root, [work, "f".repeat(40), "nope"])).toEqual({
      held: new Set(),
      unknown: new Set(["f".repeat(40), "nope"]),
    });
    const merge = await land();
    expect(await onDefaultBranch(root, [work, merge])).toEqual({
      held: new Set([work, merge]),
      unknown: new Set(),
    });
  });

  // pli_20e2ba47: in ~/Lervo/conclave the working branch is `develop`, and no main ref is there.
  it("answers for a commit Git reads only through a main ref that is there", async () => {
    const work = await commitIn(own, "a\nb\nc\nd\n");
    const first = await gitIn(root, "rev-parse", "HEAD");
    await gitIn(root, "branch", "-q", "-m", "main", "develop");
    expect(await onDefaultBranch(root, [work, first])).toEqual({
      held: new Set(),
      unknown: new Set([work, first]),
    });
    // The remote's copy alone answers, for held and for not held.
    await gitIn(root, "update-ref", "refs/remotes/origin/main", first);
    expect(await onDefaultBranch(root, [work, first])).toEqual({
      held: new Set([first]),
      unknown: new Set(),
    });
  });
});

describe("whether a landed head has the approved commit in its history (pli_c1c632c0)", () => {
  it("answers yes or no as Git does, and leaves out a pair Git gave no answer for", async () => {
    const first = await gitIn(root, "rev-parse", "HEAD");
    const work = await commitIn(own, "a\nb\nc\nd\n");
    const unread = "f".repeat(40);
    const pairs = [
      { approved: first, head: work },
      { approved: work, head: first },
      { approved: unread, head: work },
      { approved: "--all", head: work },
    ];
    expect(await landedFollows(root, pairs)).toEqual(
      new Map([
        [`${first}..${work}`, true],
        [`${work}..${first}`, false],
      ]),
    );
  });

  // pli_9cb455fb: the approved commit, fetched on its own, lies past the shallow boundary.
  it("leaves out a no in a shallow clone, where the walk stops at the boundary", async () => {
    const approved = await commitIn(root, "approved");
    await commitIn(root, "between");
    const parent = await commitIn(root, "parent");
    const head = await commitIn(root, "head");
    const shallow = resolve(base, "shallow");
    await execute("git", ["clone", "-q", "--depth", "2", `file://${root}`, shallow]);
    await gitIn(shallow, "fetch", "-q", "--depth", "1", "origin", approved);
    const past = { approved, head };
    const inside = { approved: parent, head };
    const kept = new Map([[`${parent}..${head}`, true]]);
    expect(await landedFollows(shallow, [past, inside])).toEqual(kept);
    // The whole history has the commit the shallow walk did not reach.
    await gitIn(shallow, "fetch", "-q", "--unshallow", "origin");
    expect(await landedFollows(shallow, [past])).toEqual(new Map([[`${approved}..${head}`, true]]));
  });

  it("leaves out a no when Git does not say whether the history is whole", async () => {
    const first = await gitIn(root, "rev-parse", "HEAD");
    const work = await commitIn(own, "a\nb\nc\nd\n");
    failOnce.next = (args) => args[0] === "rev-parse";
    expect(await landedFollows(root, [{ approved: work, head: first }])).toEqual(new Map());
    expect(failOnce.next).toBeNull();
  });

  it("asks whether the history is whole once, and only after a no", async () => {
    const first = await gitIn(root, "rev-parse", "HEAD");
    const work = await commitIn(own, "a\nb\nc\nd\n");
    const more = await commitIn(own, "a\nb\nc\nd\ne\n");
    asked.length = 0;
    await landedFollows(root, [{ approved: first, head: work }]);
    expect(asked).toEqual(["merge-base"]);
    asked.length = 0;
    await landedFollows(root, [
      { approved: work, head: first },
      { approved: more, head: first },
    ]);
    expect(asked).toEqual(["merge-base", "merge-base", "rev-parse"]);
  });
});

describe("the default branch's answers kept while its tips stay (pli_48ffcee4)", () => {
  it("asks Git again only when a tip moved, or for an answer Git could not give", async () => {
    const work = await commitIn(own, "a\nb\nc\nd\n");
    const unread = "f".repeat(40);
    const kept = new DefaultBranchAnswers();
    const notHeld = { held: new Set(), unknown: new Set([unread]) };
    expect(await onDefaultBranch(root, [work, unread], kept)).toEqual(notHeld);
    asked.length = 0;
    expect(await onDefaultBranch(root, [work, unread], kept)).toEqual(notHeld);
    // One read of the tips; `refs/remotes/origin/main` is not there. `not held` stands while the
    // tip stays (pli_48ffcee4); the commit Git could not read is asked again.
    expect(asked).toEqual(["for-each-ref", "merge-base"]);
    const merge = await land();
    asked.length = 0;
    const held = { held: new Set([work, merge]), unknown: new Set() };
    expect(await onDefaultBranch(root, [work, merge], kept)).toEqual(held);
    expect(asked).toEqual(["for-each-ref", "merge-base", "merge-base"]);
    asked.length = 0;
    expect(await onDefaultBranch(root, [work, merge], kept)).toEqual(held);
    expect(asked).toEqual(["for-each-ref"]);
  });

  it("answers as Git does once a shallow clone is deepened under the same tip (Orin, #1827)", async () => {
    const work = await commitIn(own, "a\nb\nc\nd\n");
    await land();
    await commitIn(root, "after the landing", "after.txt");
    const clone = resolve(base, "clone");
    await execute("git", [
      "clone",
      "-q",
      "--depth",
      "1",
      "--no-single-branch",
      `file://${root}`,
      clone,
    ]);
    const kept = new DefaultBranchAnswers();
    const shallow = await onDefaultBranch(clone, [work], kept);
    expect(shallow).toEqual({ held: new Set(), unknown: new Set() });
    const tip = await gitIn(clone, "rev-parse", "refs/heads/main");
    await gitIn(clone, "fetch", "-q", "--unshallow");
    expect(await gitIn(clone, "rev-parse", "refs/heads/main")).toBe(tip);
    expect(await onDefaultBranch(clone, [work], kept)).toEqual(
      await onDefaultBranch(clone, [work]),
    );
    expect(await onDefaultBranch(clone, [work], kept)).toEqual({
      held: new Set([work]),
      unknown: new Set(),
    });
  });

  it("drops every kept answer when a replace ref changes what the tip's history is", async () => {
    const work = await commitIn(own, "a\nb\nc\nd\n");
    const merge = await land();
    const kept = new DefaultBranchAnswers();
    expect((await onDefaultBranch(root, [work], kept)).held).toEqual(new Set([work]));
    // The tip stays where it was, but Git now reads it as a commit with no parents.
    const tree = await gitIn(root, "rev-parse", `${merge}^{tree}`);
    const orphan = await gitIn(root, "commit-tree", tree, "-m", "no parents");
    await gitIn(root, "replace", merge, orphan);
    expect(await gitIn(root, "rev-parse", "refs/heads/main")).toBe(merge);
    expect(await onDefaultBranch(root, [work], kept)).toEqual({
      held: new Set(),
      unknown: new Set(),
    });
  });

  it("answers as Git does once a full clone is made shallow under the same tip (Orin, #1827)", async () => {
    const work = await commitIn(own, "a\nb\nc\nd\n");
    await land();
    await commitIn(root, "after the landing", "after.txt");
    const clone = resolve(base, "clone");
    await execute("git", ["clone", "-q", `file://${root}`, clone]);
    const kept = new DefaultBranchAnswers();
    expect((await onDefaultBranch(clone, [work], kept)).held).toEqual(new Set([work]));
    const tip = await gitIn(clone, "rev-parse", "refs/heads/main");
    await gitIn(clone, "fetch", "-q", "--depth", "1", "origin", "main");
    expect(await gitIn(clone, "rev-parse", "refs/heads/main")).toBe(tip);
    const now = await onDefaultBranch(clone, [work]);
    expect(now).toEqual({ held: new Set(), unknown: new Set() });
    expect(await onDefaultBranch(clone, [work], kept)).toEqual(now);
  });

  it("answers as Git does once a graft takes the tip's parents away (Orin, #1827)", async () => {
    const work = await commitIn(own, "a\nb\nc\nd\n");
    const merge = await land();
    const kept = new DefaultBranchAnswers();
    expect((await onDefaultBranch(root, [work], kept)).held).toEqual(new Set([work]));
    await writeFile(resolve(root, ".git", "info", "grafts"), `${merge}\n`);
    const now = await onDefaultBranch(root, [work]);
    expect(now).toEqual({ held: new Set(), unknown: new Set() });
    expect(await onDefaultBranch(root, [work], kept)).toEqual(now);
  });

  it("asks about the tip it read, not where the ref points by the time it asks (Orin, #1827)", async () => {
    const work = await commitIn(own, "a\nb\nc\nd\n");
    const read = await gitIn(root, "rev-parse", "refs/heads/main");
    /** Moves `main` to the work once, just after the reading tells its tip. */
    class MovedAfterReading extends DefaultBranchAnswers {
      moved = false;
      override async at(repository: string, refs: readonly string[]) {
        const at = await super.at(repository, refs);
        if (at === null) return null;
        return {
          ...at,
          tip: (ref: string) => {
            const tip = at.tip(ref);
            if (!this.moved && ref === "refs/heads/main") {
              this.moved = true;
              execFileSync("git", ["-C", root, "update-ref", "refs/heads/main", work]);
            }
            return tip;
          },
        };
      }
    }
    const kept = new MovedAfterReading();
    const notHeld = { held: new Set(), unknown: new Set() };
    expect(await onDefaultBranch(root, [work], kept)).toEqual(notHeld);
    expect(kept.moved).toBe(true);
    // Back at the tip that was read, which does not hold the work: nothing wrong was kept for it.
    await gitIn(root, "update-ref", "refs/heads/main", read);
    expect(await onDefaultBranch(root, [work], kept)).toEqual(notHeld);
  });

  it("keeps at most a bounded number of answers per tip, dropping the oldest", async () => {
    const at = (await new DefaultBranchAnswers().at(root, ["refs/heads/main"]))!;
    const commits = Array.from({ length: DEFAULT_BRANCH_ANSWERS_KEPT + 1 }, (_, index) =>
      index.toString(16).padStart(40, "0"),
    );
    for (const [index, commit] of commits.entries())
      at.keep("refs/heads/main", commit, index % 2 === 0);
    expect(at.known("refs/heads/main", commits[0]!)).toBeUndefined();
    expect(at.known("refs/heads/main", commits[1]!)).toBe(false);
    expect(at.known("refs/heads/main", commits[2]!)).toBe(true);
    at.keep("refs/heads/main", "e".repeat(40), null);
    expect(at.known("refs/heads/main", "e".repeat(40))).toBeUndefined();
  });
});

// pli_e8dcd090: on 2026-12-30 a turn end asked of 26 results each commit approved for any of them.
describe("what is asked of each result (pli_e8dcd090)", () => {
  it("pairs no result with a commit approved for another one", async () => {
    const first = await commitIn(own, "A\nb\nc\n");
    const second = await commitIn(own, "A\nB\nc\n");
    const later = await commitIn(own, "A\nB\nC\n");
    await land();
    asked.length = 0;
    const read = await landedBy(root, [
      { commit: first, approved: [second] },
      { commit: second, approved: [later] },
    ]);
    // `later` carries `first` too, and main holds it, but nobody approved it for that result.
    expect([...read.landed.covering]).toEqual([
      [first, [second]],
      [second, [later]],
    ]);
    const two = asked.length;
    asked.length = 0;
    await landedBy(root, [{ commit: first, approved: [second] }]);
    expect(two).toBe(asked.length * 2);
  });

  it("asks two results that name one commit once, with what was approved for either", async () => {
    const result = await commitIn(own, "A\nb\nc\n");
    const second = await commitIn(own, "A\nB\nc\n");
    const later = await commitIn(own, "A\nB\nC\n");
    await land();
    const read = await landedBy(root, [
      { commit: result, approved: [second] },
      { commit: result, approved: [later] },
    ]);
    expect([...read.landed.covering]).toEqual([[result, [second, later]]]);
  });
});

// pli_552afa3b: on 2026-12-19 every look of ~/Lervo/lervo judged the same open results again,
// about 0.55 s of landedBy each, though main had not moved.
describe("landing judgments kept while the history stays (pli_552afa3b, pli_e8dcd090)", () => {
  const keptJudgments = (): LandedKept => new LandedJudgments(new DefaultBranchAnswers());

  it("judges no commit again, and asks only what main holds once main moves", async () => {
    const result = await commitIn(own, "A\nb\nc\n");
    const child = await commitIn(own, "A\nB\nc\n");
    const elsewhere = await commitIn(root, "elsewhere", "other.txt");
    const merge = await land();
    const kept = keptJudgments();
    const fresh = await landedBy(root, [
      { commit: merge, approved: [child, elsewhere] },
      { commit: result, approved: [child, elsewhere] },
    ]);
    expect(fresh.landed.covering.get(result)).toEqual([child]);
    expect(
      await landedBy(
        root,
        [
          { commit: merge, approved: [child, elsewhere] },
          { commit: result, approved: [child, elsewhere] },
        ],
        kept,
      ),
    ).toEqual(fresh);
    asked.length = 0;
    expect(
      await landedBy(
        root,
        [
          { commit: merge, approved: [child, elsewhere] },
          { commit: result, approved: [child, elsewhere] },
        ],
        kept,
      ),
    ).toEqual(fresh);
    // One read of main's tips, and nothing asked of the judged commits.
    expect(asked).toEqual(["for-each-ref"]);
    await commitIn(root, "later", "later.txt");
    asked.length = 0;
    expect(
      await landedBy(
        root,
        [
          { commit: merge, approved: [child, elsewhere] },
          { commit: result, approved: [child, elsewhere] },
        ],
        kept,
      ),
    ).toEqual(fresh);
    // Whether `elsewhere`, which the merge has in its history, had landed before it by a merge: where
    // main's line enters the merge, what it was built on, and what came after `elsewhere` up to that.
    // Then whether main holds the one approved commit carrying the result.
    const before = ["rev-list", "rev-list", "rev-list"];
    expect(asked).toEqual(["for-each-ref", ...before, "merge-base"]);
  });

  it("counts an approved commit that carries the result from the look after main took it", async () => {
    const result = await commitIn(own, "A\nb\nc\n");
    const later = await commitIn(own, "A\nB\nc\n");
    const before = await gitIn(root, "rev-parse", "main");
    const kept = keptJudgments();
    const covering = async () =>
      (await landedBy(root, [{ commit: result, approved: [later] }], kept)).landed.covering.get(
        result,
      ) ?? [];
    expect(await covering()).toEqual([]);
    await land();
    expect(await covering()).toEqual([later]);
    await gitIn(root, "reset", "-q", "--hard", before);
    expect(await covering()).toEqual([]);
  });

  it("keeps nothing a judgment made while a Git call failed, and judges as Git answers once it can", async () => {
    const approved = await commitIn(own, "A\nb\nc\n");
    const theirs = await commitIn(root, "a\nb\nC\n");
    await mergeMain();
    const merge = await land();
    const blob = await gitIn(root, "rev-parse", `${theirs}:file.txt`);
    const object = resolve(root, ".git", "objects", blob.slice(0, 2), blob.slice(2));
    const bytes = await readFile(object);
    await unlink(object);
    const kept = keptJudgments();
    const unreadable = await landedBy(root, [{ commit: merge }], kept);
    expect(unreadable.misses.get(merge)).toContainEqual(
      expect.objectContaining({ code: "merge_unreadable" }),
    );
    asked.length = 0;
    expect(await landedBy(root, [{ commit: merge }], kept)).toEqual(unreadable);
    expect(asked).toContain("show");
    await writeFile(object, bytes);
    const read = await landedBy(root, [{ commit: merge }], kept);
    expect([...read.misses]).toEqual([]);
    expect(read.landed.covering.get(merge)).toContain(approved);
  });

  it("keeps no pair one main ref failed on while the other said it does not hold it (Orin, pli_c42a909c)", async () => {
    const result = await commitIn(own, "A\nb\nc\n");
    const later = await commitIn(own, "A\nB\nc\n");
    // The remote's copy is as of a fetch before the landing, so it does not hold `later`.
    await gitIn(root, "update-ref", DEFAULT_TRACKING_REF, await gitIn(root, "rev-parse", "main"));
    const tip = await land();
    const kept = keptJudgments();
    failOnce.next = (args) =>
      args[0] === "merge-base" &&
      args[1] === "--is-ancestor" &&
      args[2] === later &&
      args[3] === tip;
    expect([
      ...(await landedBy(root, [{ commit: result, approved: [later] }], kept)).landed.covering,
    ]).toEqual([]);
    expect(failOnce.next).toBeNull();
    expect(
      (await landedBy(root, [{ commit: result, approved: [later] }], kept)).landed.covering.get(
        result,
      ),
    ).toEqual([later]);
  });

  it("judges again when main's history changes under the same tips", async () => {
    const result = await commitIn(own, "A\nb\nc\n");
    const later = await commitIn(own, "A\nB\nc\n");
    const tip = await land();
    const kept = keptJudgments();
    expect(
      (await landedBy(root, [{ commit: result, approved: [later] }], kept)).landed.covering.get(
        result,
      ),
    ).toEqual([later]);
    // The tip stays, but Git now reads it as a commit with no parents, so main holds no `later`.
    const tree = await gitIn(root, "rev-parse", `${tip}^{tree}`);
    await gitIn(root, "replace", tip, await gitIn(root, "commit-tree", tree, "-m", "no parents"));
    expect(await gitIn(root, "rev-parse", "refs/heads/main")).toBe(tip);
    const now = await landedBy(root, [{ commit: result, approved: [later] }]);
    expect([...now.landed.covering]).toEqual([]);
    expect(await landedBy(root, [{ commit: result, approved: [later] }], kept)).toEqual(now);
  });

  it("judges a merge again when a replace ref changes its parents, and once it is gone", async () => {
    const first = await gitIn(root, "rev-parse", "main");
    const approved = await commitIn(own, "A\nb\nc\n");
    const merge = await land();
    const kept = keptJudgments();
    const landed = async () =>
      (await landedBy(root, [{ commit: merge, approved: [approved] }], kept)).landed.covering.get(
        merge,
      );
    expect(await landed()).toContain(approved);
    await gitIn(root, "replace", "--graft", merge, first);
    expect(await landed()).toBeUndefined();
    await gitIn(root, "replace", "-d", merge);
    expect(await landed()).toContain(approved);
  });

  it("keeps no pair Git could not read, and asks of it again", async () => {
    const result = await commitIn(own, "A\nb\nc\n");
    await land();
    const kept = keptJudgments();
    const missing = "f".repeat(40);
    expect([
      ...(await landedBy(root, [{ commit: result, approved: [missing] }], kept)).landed.covering,
    ]).toEqual([]);
    asked.length = 0;
    expect([
      ...(await landedBy(root, [{ commit: result, approved: [missing] }], kept)).landed.covering,
    ]).toEqual([]);
    expect(asked).toContain("merge-base");
  });

  it("keeps at most a bounded number of judgments, dropping the oldest", async () => {
    const bound = 3;
    const at = (await new LandedJudgments<number, string>(new DefaultBranchAnswers(), bound).at(
      root,
      ["refs/heads/main"],
    ))!;
    const commits = Array.from({ length: bound + 1 }, (_, index) =>
      index.toString(16).padStart(40, "0"),
    );
    for (const [index, commit] of commits.entries()) {
      at.keepOne(commit, index);
      at.keepPair(commit, "e".repeat(40), `${index}`);
    }
    expect(at.one(commits[0]!)).toBeUndefined();
    expect(at.one(commits[1]!)).toBe(1);
    expect(at.pair(commits[0]!, "e".repeat(40))).toBeUndefined();
    expect(at.pair(commits[1]!, "e".repeat(40))).toBe("1");
  });
});
