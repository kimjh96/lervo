import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DefaultBranchAnswers } from "../src/work-default-branch-answers.js";
import { LandedJudgments } from "../src/work-landed-judgments.js";
import { landedBy, type LandedKept } from "../src/work-landed.js";

/** What the code under test asked Git, and the calls that get no answer, as from a stopped Git. */
const git = vi.hoisted(() => ({
  asked: [] as string[][],
  fails: null as ((args: readonly string[]) => boolean) | null,
}));
vi.mock("../src/workspace-base-git.js", async (original) => {
  const real = await original<typeof import("../src/workspace-base-git.js")>();
  return {
    ...real,
    runGit: (...call: Parameters<typeof real.runGit>) => {
      git.asked.push([...call[1]]);
      return git.fails?.(call[1]) === true
        ? Promise.reject(new real.GitRunError(null, "git was stopped"))
        : real.runGit(...call);
    },
  };
});

const execute = promisify(execFile);
let base = "";
/** The main checkout, where `main` lands work. */
let root = "";
/** The worker's own worktree, on branch `own`. */
let own = "";

const gitIn = async (directory: string, ...args: string[]) => {
  const who = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
  return (await execute("git", ["-C", directory, ...who, ...args])).stdout.trim();
};

async function commitIn(directory: string, file: string): Promise<string> {
  await writeFile(resolve(directory, file), file);
  await gitIn(directory, "add", ".");
  await gitIn(directory, "commit", "-q", "-m", file);
  return gitIn(directory, "rev-parse", "HEAD");
}

async function land(): Promise<string> {
  await gitIn(root, "merge", "-q", "--no-ff", "-m", "land", "own");
  return gitIn(root, "rev-parse", "HEAD");
}

const mergeMain = () => gitIn(own, "merge", "-q", "--no-edit", "main");

/** The commits among `approved` that Git says had landed before the result. */
const before = async (
  result: string,
  approved: string[],
  kept: LandedKept = new LandedJudgments(new DefaultBranchAnswers()),
) => {
  const read =
    (await landedBy(root, [{ commit: result, approved }], kept)).landed.before.get(result) ?? [];
  // `lervo work done` keeps no answers, and must say what a look says.
  if (git.fails === null)
    expect(
      (await landedBy(root, [{ commit: result, approved }])).landed.before.get(result) ?? [],
    ).toEqual(read);
  return read;
};

beforeEach(async () => {
  base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-work-landed-before-")));
  root = resolve(base, "main");
  own = resolve(base, "own");
  await execute("git", ["init", "-q", "-b", "main", root]);
  await commitIn(root, "start");
  await gitIn(root, "worktree", "add", "-q", "-b", "own", own);
});
afterEach(async () => {
  git.fails = null;
  await rm(base, { recursive: true, force: true });
});

/** One work that lands twice: `first`, then `second` made on the main that holds it. */
async function twoSteps() {
  const first = await commitIn(own, "first");
  await land();
  await commitIn(root, "elsewhere");
  await mergeMain();
  const second = await commitIn(own, "second");
  return { first, second };
}

describe("an approved commit that had landed before the result (pli_66fd2b3d)", () => {
  it("is told for the second commit and for the merge that landed it, and covers neither", async () => {
    const { first, second } = await twoSteps();
    expect(await before(second, [first])).toEqual([first]);
    const merge = await land();
    await commitIn(root, "later");
    for (const result of [second, merge]) {
      const { landed } = await landedBy(root, [{ commit: result, approved: [first] }]);
      expect(landed.before.get(result)).toEqual([first]);
      expect(landed.covering.get(result) ?? []).not.toContain(first);
    }
  });

  it("is not told for a fix that landed in the same merge", async () => {
    const reviewed = await commitIn(own, "reviewed");
    await commitIn(root, "elsewhere");
    await mergeMain();
    const fix = await commitIn(own, "fix");
    expect(await before(fix, [reviewed])).toEqual([]);
    const merge = await land();
    expect(await before(fix, [reviewed])).toEqual([]);
    expect(await before(merge, [reviewed])).toEqual([]);
  });

  // Orin on 2082b11257: each of these closed a result with a change nobody had approved.
  it("is not told when a fix nobody approved landed in the same merge, whatever came later", async () => {
    const reviewed = await commitIn(own, "reviewed");
    await commitIn(own, "unseen fix");
    await land();
    await commitIn(root, "elsewhere");
    await mergeMain();
    const later = await commitIn(own, "later");
    expect(await before(later, [reviewed])).toEqual([]);
    expect(await before(await land(), [reviewed])).toEqual([]);
  });

  it("is not told when a conflict resolved by hand landed with it", async () => {
    const write = async (directory: string, text: string) => {
      await writeFile(resolve(directory, "same"), text);
      await gitIn(directory, "add", ".");
      await gitIn(directory, "commit", "-q", "-m", text);
      return gitIn(directory, "rev-parse", "HEAD");
    };
    const reviewed = await write(own, "own");
    await write(root, "main");
    await mergeMain().catch(() => "");
    await write(own, "by hand");
    await land();
    await mergeMain();
    expect(await before(await commitIn(own, "later"), [reviewed])).toEqual([]);
  });

  it("is not told when its branch had merged a side branch that main did not hold", async () => {
    const reviewed = await commitIn(own, "reviewed");
    await commitIn(root, "elsewhere");
    await mergeMain();
    await gitIn(root, "branch", "side");
    const side = resolve(base, "side");
    await gitIn(root, "worktree", "add", "-q", side, "side");
    await commitIn(side, "unseen");
    await gitIn(own, "merge", "-q", "--no-edit", "side");
    await land();
    await mergeMain();
    expect(await before(await commitIn(own, "later"), [reviewed])).toEqual([]);
  });

  it("is told when it took main before it landed, beside other pull requests in one landing", async () => {
    const first = await commitIn(own, "first");
    await commitIn(root, "elsewhere");
    await mergeMain();
    await gitIn(root, "branch", "landing");
    await gitIn(root, "branch", "side");
    const [landing, side] = [resolve(base, "landing"), resolve(base, "side")];
    await gitIn(root, "worktree", "add", "-q", side, "side");
    await commitIn(side, "another pull request");
    await gitIn(root, "worktree", "add", "-q", landing, "landing");
    await gitIn(landing, "merge", "-q", "--no-ff", "--no-edit", "own");
    await gitIn(landing, "merge", "-q", "--no-ff", "--no-edit", "side");
    await commitIn(root, "meanwhile");
    await gitIn(root, "merge", "-q", "--no-ff", "-m", "land", "landing");
    await mergeMain();
    expect(await before(await commitIn(own, "second"), [first])).toEqual([first]);
  });

  it(
    "is not told when more merges landed with it than are looked at",
    { timeout: 60_000 },
    async () => {
      const reviewed = await commitIn(own, "reviewed");
      const takeMain = async (times: number) => {
        for (let time = 0; time < times; time++) {
          await gitIn(root, "commit", "-q", "--allow-empty", "-m", "elsewhere");
          await mergeMain();
        }
      };
      // With the landing itself, 32 merges are looked at.
      await takeMain(31);
      const under = await gitIn(own, "rev-parse", "HEAD");
      const main = await gitIn(root, "rev-parse", "HEAD");
      await land();
      await mergeMain();
      expect(await before(await commitIn(own, "second"), [reviewed])).toEqual([reviewed]);
      await gitIn(root, "reset", "-q", "--hard", main);
      await gitIn(own, "reset", "-q", "--hard", under);
      await takeMain(1);
      await land();
      await mergeMain();
      expect(await before(await commitIn(own, "second"), [reviewed])).toEqual([]);
    },
  );

  it("is not told while the first commit is not on main", async () => {
    const first = await commitIn(own, "first");
    expect(await before(await commitIn(own, "second"), [first])).toEqual([]);
  });

  it("is not told for a commit made straight on main, which no merge brought", async () => {
    const direct = await commitIn(root, "direct");
    await commitIn(own, "first");
    await land();
    await mergeMain();
    expect(await before(await commitIn(own, "second"), [direct])).toEqual([]);
    await commitIn(root, "elsewhere");
    await mergeMain();
    expect(await before(await commitIn(own, "third"), [direct])).toEqual([]);
  });

  it("is told for the landing merge alone when the branch never took main", async () => {
    const first = await commitIn(own, "first");
    await land();
    const second = await commitIn(own, "second");
    const merge = await land();
    expect(await before(second, [first])).toEqual([]);
    expect(await before(merge, [first])).toEqual([first]);
  });

  it("is not told when any Git call gives no answer, and is asked again at the next look", async () => {
    const { first } = await twoSteps();
    const merge = await land();
    const calls: Record<string, (args: readonly string[]) => boolean> = {
      "where the line enters the result": (args) => args.includes(`^${merge}`),
      "the tip": (args) => args[0] === "rev-parse" && args[1] === "--verify",
      "the merge's parent": (args) => args[0] === "rev-list" && args.includes("-n"),
      "whether the first commit is in the result": (args) =>
        args[0] === "merge-base" && args[2] === first && args[3] === merge,
      "what landed after it": (args) => args.includes(`^${first}`),
      "the landing merge made again": (args) => args.includes("--remerge-diff"),
    };
    for (const [name, fails] of Object.entries(calls)) {
      const kept: LandedKept = new LandedJudgments(new DefaultBranchAnswers());
      git.fails = fails;
      expect(await before(merge, [first], kept), name).toEqual([]);
      git.fails = null;
      expect(await before(merge, [first], kept), name).toEqual([first]);
    }
  });

  it("is asked once while main's tip stays", async () => {
    const { first } = await twoSteps();
    const merge = await land();
    const kept: LandedKept = new LandedJudgments(new DefaultBranchAnswers());
    expect(await before(merge, [first], kept)).toEqual([first]);
    git.asked.length = 0;
    await landedBy(root, [{ commit: merge, approved: [first] }], kept);
    expect(git.asked.map(([name]) => name)).toEqual(["for-each-ref"]);
  });
});
