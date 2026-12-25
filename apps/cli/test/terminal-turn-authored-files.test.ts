import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { WorkDeadlineExceededError } from "../../../packages/repository-knowledge/src/work-deadline.js";

import {
  createdCommits,
  turnAuthoredFiles,
  type TurnEnd,
} from "../src/terminal-turn-authored-files.js";

const run = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

// Commits before the turn carry an old date. The reflog keeps the real time of each step, so a turn
// starts a second after its setup and a commit it makes is the turn's whatever date it carries.
const BEFORE_TURN = "2026-01-01T00:00:00Z";

async function git(root: string, args: string[], dated = false) {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@lervo.invalid",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@lervo.invalid",
    ...(dated ? { GIT_AUTHOR_DATE: BEFORE_TURN, GIT_COMMITTER_DATE: BEFORE_TURN } : {}),
  };
  return (await run("git", ["-C", root, ...args], { env })).stdout.trim();
}

async function files(root: string): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  for (const name of await readdir(root)) {
    if (name === ".git") continue;
    const bytes = await readFile(join(root, name));
    hashes[name] = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  }
  return hashes;
}

/** main has a.md and b.ts; `other`, made before the turn, also changes c.ts. */
async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-authored-"));
  roots.push(root);
  await git(root, ["init", "-q", "-b", "main"]);
  await writeFile(join(root, "a.md"), "# A\n");
  await writeFile(join(root, "b.ts"), "export const b = 1;\n");
  await writeFile(join(root, "c.ts"), "export const c = 1;\n");
  await git(root, ["add", "."]);
  await git(root, ["commit", "-q", "-m", "base"], true);
  await git(root, ["checkout", "-q", "-b", "other"]);
  await writeFile(join(root, "c.ts"), "export const c = 2;\n");
  await git(root, ["commit", "-q", "-am", "other's work"], true);
  await git(root, ["checkout", "-q", "main"]);
  const preparedHead = await git(root, ["rev-parse", "HEAD"]);
  const beforeFiles = await files(root);
  await new Promise((done) => setTimeout(done, 1100));
  return { root, preparedHead, beforeFiles, turnStartedAt: new Date() };
}

async function createdInTurn(input: Awaited<ReturnType<typeof repository>>) {
  const started = Math.floor(input.turnStartedAt.getTime() / 1000);
  const created = await createdCommits(input.root, started, undefined);
  return created && new Set(created.map((commit) => commit.hash));
}

async function authored(
  input: Awaited<ReturnType<typeof repository>>,
  head: string | null,
  end?: TurnEnd,
) {
  const afterFiles = await files(input.root);
  const bound = await turnAuthoredFiles({
    root: input.root,
    preparedHead: head,
    turnStartedAt: input.turnStartedAt,
    beforeFiles: input.beforeFiles,
    afterFiles,
    ...(end === undefined ? {} : { end }),
  });
  return Object.keys(afterFiles)
    .concat(Object.keys(input.beforeFiles))
    .filter((path, index, all) => all.indexOf(path) === index)
    .filter((path) => bound[path] !== input.beforeFiles[path])
    .sort();
}

describe("the files a terminal declaration binds (pli_9a96e2a5)", () => {
  it("binds only the turn's edit after switching to a branch made before the turn", async () => {
    const repo = await repository();
    await git(repo.root, ["checkout", "-q", "other"]);
    await writeFile(join(repo.root, "b.ts"), "export const b = 2;\n");
    await writeFile(join(repo.root, "d.ts"), "export const d = 1;\n");
    expect(await authored(repo, repo.preparedHead)).toEqual(["b.ts", "d.ts"]);
  });

  it("binds the turn's commits but not what a merge of older work brought in", async () => {
    const repo = await repository();
    await git(repo.root, ["merge", "-q", "--no-edit", "other"]);
    await writeFile(join(repo.root, "a.md"), "# A, revised\n");
    await git(repo.root, ["commit", "-q", "-am", "the turn's change"]);
    expect(await authored(repo, repo.preparedHead)).toEqual(["a.md"]);
  });

  /** Another worktree commits e.ts on `other` during the turn; `published` puts it on a remote. */
  async function madeElsewhere(repo: Awaited<ReturnType<typeof repository>>, published: boolean) {
    const elsewhere = `${repo.root}-elsewhere`;
    roots.push(elsewhere);
    await git(repo.root, ["worktree", "add", "-q", elsewhere, "other"]);
    await writeFile(join(elsewhere, "e.ts"), "export const e = 1;\n");
    await git(elsewhere, ["add", "e.ts"]);
    await git(elsewhere, ["commit", "-q", "-m", "work elsewhere, during the turn"]);
    if (published)
      await git(repo.root, ["update-ref", "refs/remotes/origin/other", "refs/heads/other"]);
  }

  async function workElsewhere(repo: Awaited<ReturnType<typeof repository>>, published: boolean) {
    await madeElsewhere(repo, published);
    await git(repo.root, ["merge", "-q", "--no-edit", "other"]);
    await writeFile(join(repo.root, "a.md"), "# A, revised\n");
    await git(repo.root, ["commit", "-q", "-am", "the turn's change"]);
  }

  it("does not bind another agent's published work the turn merged (pli_a833ba95)", async () => {
    // Merged to main while the turn ran, it is dated after the turn began, but a remote holds it.
    const repo = await repository();
    await workElsewhere(repo, true);
    expect(await authored(repo, repo.preparedHead)).toEqual(["a.md"]);
  });

  it("binds unpublished work from another worktree that the turn merged", async () => {
    // Such as a subagent's branch: no remote holds it, so it stays the turn's to declare.
    const repo = await repository();
    await workElsewhere(repo, false);
    expect(await authored(repo, repo.preparedHead)).toEqual(["a.md", "e.ts"]);
  });

  /** The turn, on its own branch, takes what another worktree committed while it ran. */
  async function onOwnBranch(landed: boolean) {
    const repo = await repository();
    await git(repo.root, ["checkout", "-q", "-b", "mine"]);
    await madeElsewhere(repo, false);
    // The team lands on the local main and pushes nothing.
    if (landed) await git(repo.root, ["update-ref", "refs/heads/main", "refs/heads/other"]);
    await writeFile(join(repo.root, "a.md"), "# A, revised\n");
    await git(repo.root, ["commit", "-q", "-am", "the turn's change"]);
    return repo;
  }

  it.each(["rebase", "merge"])(
    "does not bind work landed on the local base branch that the turn took by %s (pli_c670f2c3)",
    async (way) => {
      const repo = await onOwnBranch(true);
      await git(repo.root, way === "rebase" ? ["rebase", "-q", "main"] : ["merge", "-q", "main"]);
      expect(await authored(repo, repo.preparedHead)).toEqual(["a.md"]);
    },
  );

  const land = (root: string) => git(root, ["update-ref", "refs/heads/main", "refs/heads/mine"]);

  it.each(["merge --no-ff", "merge --ff", "rebase"])(
    "keeps a subagent's work taken by %s once the turn lands its own branch on the base",
    async (way) => {
      const repo = await onOwnBranch(false);
      await git(repo.root, [...way.split(" "), "-q", "other"]);
      await land(repo.root);
      expect(await authored(repo, repo.preparedHead)).toEqual(["a.md", "e.ts"]);
    },
  );

  // The reflog keeps whole seconds, so a step that has to come later waits for the next one.
  const nextSecond = () => new Promise((done) => setTimeout(done, 1100));

  it("keeps a subagent's work landed by a merge commit the turn's branch then follows", async () => {
    const repo = await onOwnBranch(false);
    await git(repo.root, ["merge", "-q", "--no-edit", "other"]);
    const landing = `${repo.root}-landing`;
    roots.push(landing);
    await git(repo.root, ["worktree", "add", "-q", landing, "main"]);
    await git(landing, ["merge", "-q", "--no-ff", "--no-edit", "mine"]);
    expect(await authored(repo, repo.preparedHead)).toEqual(["a.md", "e.ts"]);
    // A teammate's work on top of that landing is not the turn's.
    await writeFile(join(landing, "f.ts"), "export const f = 1;\n");
    await git(landing, ["add", "f.ts"]);
    await git(landing, ["commit", "-q", "-m", "a teammate's work"]);
    await nextSecond();
    await git(repo.root, ["merge", "-q", "--ff-only", "main"]);
    expect(await authored(repo, repo.preparedHead)).toEqual(["a.md", "e.ts"]);
  });

  it.each(["merge", "rebase"])(
    "keeps a subagent's work whose own branch lands after the turn took it, then follows by %s",
    async (way) => {
      const repo = await onOwnBranch(false);
      await git(repo.root, ["merge", "-q", "--no-edit", "other"]);
      await nextSecond();
      await git(repo.root, ["update-ref", "refs/heads/main", "refs/heads/other"]);
      expect(await authored(repo, repo.preparedHead)).toEqual(["a.md", "e.ts"]);
      await git(repo.root, [way, "-q", "main"]);
      expect(await authored(repo, repo.preparedHead)).toEqual(["a.md", "e.ts"]);
      await land(repo.root);
      expect(await authored(repo, repo.preparedHead)).toEqual(["a.md", "e.ts"]);
    },
  );

  it("keeps a subagent's work the turn fast-forwarded to and then landed", async () => {
    const repo = await repository();
    await git(repo.root, ["checkout", "-q", "-b", "mine"]);
    await madeElsewhere(repo, false);
    await git(repo.root, ["merge", "-q", "--ff-only", "other"]);
    await land(repo.root);
    // Work `other` held before the turn, c.ts, came with it and stays out.
    expect(await authored(repo, repo.preparedHead)).toEqual(["e.ts"]);
  });

  it("leaves out landed work the turn fast-forwarded to, also after it lands its own", async () => {
    const repo = await repository();
    await git(repo.root, ["checkout", "-q", "-b", "mine"]);
    await madeElsewhere(repo, false);
    await git(repo.root, ["update-ref", "refs/heads/main", "refs/heads/other"]);
    // A step in the same second counts as the turn's.
    await nextSecond();
    await git(repo.root, ["merge", "-q", "--ff-only", "main"]);
    await writeFile(join(repo.root, "a.md"), "# A, revised\n");
    await git(repo.root, ["commit", "-q", "-am", "the turn's change"]);
    await land(repo.root);
    expect(await authored(repo, repo.preparedHead)).toEqual(["a.md"]);
  });

  it.each(["rebase", "merge"])(
    "leaves out landed work taken by %s after the turn lands its own branch too",
    async (way) => {
      const repo = await onOwnBranch(true);
      await git(repo.root, [way, "-q", "main"]);
      await land(repo.root);
      expect(await authored(repo, repo.preparedHead)).toEqual(["a.md"]);
    },
  );

  it("leaves out work the turn only checked out before a teammate landed it", async () => {
    const repo = await onOwnBranch(false);
    await git(repo.root, ["checkout", "-q", "--detach", "other"]);
    await git(repo.root, ["checkout", "-q", "mine"]);
    await git(repo.root, ["update-ref", "refs/heads/main", "refs/heads/other"]);
    await git(repo.root, ["merge", "-q", "main"]);
    expect(await authored(repo, repo.preparedHead)).toEqual(["a.md"]);
  });

  it("judges a turn read after its end as it ended, whatever lands later", async () => {
    const repo = await onOwnBranch(false);
    await git(repo.root, ["checkout", "-q", "--detach", "other"]);
    const head = await git(repo.root, ["rev-parse", "HEAD"]);
    const end = { head, mergeHeads: [], at: new Date() };
    expect(await authored(repo, repo.preparedHead, end)).toEqual(["e.ts"]);
    await nextSecond();
    await git(repo.root, ["update-ref", "refs/heads/main", "refs/heads/other"]);
    expect(await authored(repo, repo.preparedHead, end)).toEqual(["e.ts"]);
  });

  it("leaves out landed work a detached checkout merged", async () => {
    const repo = await onOwnBranch(true);
    await git(repo.root, ["checkout", "-q", "--detach"]);
    await git(repo.root, ["merge", "-q", "main"]);
    expect(await authored(repo, repo.preparedHead)).toEqual(["a.md"]);
  });

  it("binds a landed file the turn resolved a conflict in", async () => {
    const repo = await onOwnBranch(true);
    await writeFile(join(repo.root, "e.ts"), "export const e = 9;\n");
    await git(repo.root, ["add", "."]);
    await git(repo.root, ["commit", "-q", "-m", "the turn's e"]);
    await expect(git(repo.root, ["merge", "-q", "main"])).rejects.toThrow();
    await writeFile(join(repo.root, "e.ts"), "export const e = 10;\n");
    await git(repo.root, ["add", "."]);
    await git(repo.root, ["commit", "-q", "--no-edit"]);
    expect(await authored(repo, repo.preparedHead)).toEqual(["a.md", "e.ts"]);
  });

  it("counts nothing on the base as shared when Git keeps no reflog", async () => {
    const repo = await onOwnBranch(false);
    await land(repo.root);
    await rm(join(repo.root, ".git/logs"), { recursive: true });
    expect(await authored(repo, repo.preparedHead)).toEqual(["a.md"]);
  });

  it("binds a subagent's branch the turn merged into its own branch, not yet on the base", async () => {
    const repo = await onOwnBranch(false);
    await git(repo.root, ["merge", "-q", "other"]);
    expect(await authored(repo, repo.preparedHead)).toEqual(["a.md", "e.ts"]);
  });

  it("binds by the remote alone when the base branch has no local copy", async () => {
    const repo = await onOwnBranch(false);
    await git(repo.root, ["update-ref", "refs/remotes/origin/main", "refs/heads/main"]);
    await git(repo.root, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    await git(repo.root, ["branch", "-q", "-D", "main"]);
    await git(repo.root, ["merge", "-q", "other"]);
    expect(await authored(repo, repo.preparedHead)).toEqual(["a.md", "e.ts"]);
  });

  it.each([
    ["published", true, ["a.md"]],
    ["unpublished", false, ["a.md", "e.ts"]],
  ])(
    "judges %s work the same while its merge waits for its commit (pli_c670f2c3)",
    async (_name, published, expected) => {
      const repo = await repository();
      await madeElsewhere(repo, published);
      await git(repo.root, ["merge", "-q", "--no-commit", "--no-ff", "other"]);
      await writeFile(join(repo.root, "a.md"), "# A, revised\n");
      expect(await authored(repo, repo.preparedHead)).toEqual(expected);
    },
  );

  it.each([
    "fix: allow a fast-forward merge",
    "fix: name the turn (start)",
    "fix: name the turn (finish): again",
    "Fast-forward",
  ])(
    "binds a commit whose own subject reads like a move of HEAD: %s (pli_def3683f)",
    async (title) => {
      const repo = await repository();
      await git(repo.root, ["checkout", "-q", "-b", "mine"]);
      await writeFile(join(repo.root, "b.ts"), "export const b = 4;\n");
      await git(repo.root, ["commit", "-q", "-am", title, `--date=${BEFORE_TURN}`]);
      const committed = await git(repo.root, ["rev-parse", "HEAD"]);
      expect(await createdInTurn(repo)).toEqual(new Set([committed]));
      expect(await authored(repo, repo.preparedHead)).toEqual(["b.ts"]);
      await git(repo.root, ["rebase", "-q", "--committer-date-is-author-date", "other"]);
      expect(await authored(repo, repo.preparedHead)).toEqual(["b.ts"]);
    },
  );

  it.each([
    ["a merge", ["merge", "-q", "other"]],
    ["a merge given a message", ["merge", "-q", "-m", "take other", "other"]],
    ["a cherry-pick", ["cherry-pick", "--ff", "other"]],
    ["a rebase", ["rebase", "-q", "other"]],
    ["a pull", ["pull", "-q", "--ff-only", ".", "other"]],
  ])("creates no commit by %s that fast-forwards", async (_name, args) => {
    const repo = await repository();
    await git(repo.root, args);
    expect(await git(repo.root, ["rev-parse", "HEAD"])).toBe(
      await git(repo.root, ["rev-parse", "other"]),
    );
    expect(await createdInTurn(repo)).toEqual(new Set());
  });

  it("binds a commit the turn rebased even when the rebase dates it before the turn", async () => {
    const repo = await repository();
    await git(repo.root, ["checkout", "-q", "-b", "mine"]);
    await writeFile(join(repo.root, "b.ts"), "export const b = 3;\n");
    await git(repo.root, ["commit", "-q", "-am", "the turn's change", `--date=${BEFORE_TURN}`]);
    // The rebased commit carries its old author date as its commit date; the reflog does not.
    await git(repo.root, ["rebase", "-q", "--committer-date-is-author-date", "other"]);
    expect(await authored(repo, repo.preparedHead)).toEqual(["b.ts"]);
  });

  it("stops at its deadline instead of binding every change as unreadable history", async () => {
    const repo = await repository();
    await writeFile(join(repo.root, "b.ts"), "export const b = 2;\n");
    await expect(
      turnAuthoredFiles({
        root: repo.root,
        preparedHead: repo.preparedHead,
        turnStartedAt: repo.turnStartedAt,
        beforeFiles: repo.beforeFiles,
        afterFiles: await files(repo.root),
        deadlineAt: performance.now() - 1,
      }),
    ).rejects.toBeInstanceOf(WorkDeadlineExceededError);
  });

  it("reports its deadline, not unreadable history, when the reflog read is past it", async () => {
    const repo = await repository();
    await expect(createdCommits(repo.root, 0, performance.now() - 1)).rejects.toBeInstanceOf(
      WorkDeadlineExceededError,
    );
    expect(await createdCommits(repo.root, 0, undefined)).not.toBeNull();
  });

  it("binds every change, as before, when the checkout had no Git head", async () => {
    const repo = await repository();
    await git(repo.root, ["checkout", "-q", "other"]);
    expect(await authored(repo, null)).toEqual(["c.ts"]);
  });
});
