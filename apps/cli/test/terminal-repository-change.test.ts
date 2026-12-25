import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { captureRepositorySnapshot } from "@lervo/orchestrator";
import { afterEach, expect, it } from "vitest";

import { rememberLifecycleRepositorySnapshot } from "../src/terminal-lifecycle-snapshot.js";
import { writePreparedRepositorySnapshot } from "../src/terminal-prepared-snapshot.js";
import {
  plannedTerminalRepositoryChange,
  stoppedTurnPaths,
  turnChangedPaths,
} from "../src/terminal-repository-change.js";
import type { TerminalLifecycleInspection } from "../src/terminal-hook-contract.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const observationId = "tobs_changeSource01";
const storage = (version: 1 | 2 | 3) => ({
  writableEventSchemaVersion: version,
  artifacts: {
    put: async (content: string) => ({
      contentHash: `sha256:${createHash("sha256").update(content).digest("hex")}`,
    }),
  } as never,
});

async function changedTurn() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-change-"));
  roots.push(root);
  await mkdir(resolve(root, "src"));
  await writeFile(resolve(root, "src/a.ts"), "export const a = 1;\n");
  const before = await captureRepositorySnapshot(root);
  await writePreparedRepositorySnapshot(root, { schemaVersion: 1, observationId, ...before });
  await writeFile(resolve(root, "src/a.ts"), "export const a = 2;\n");
  await writeFile(resolve(root, "src/b.ts"), "export const b = 1;\n");
  const after = await captureRepositorySnapshot(root);
  const lifecycle = {
    repositoryChange: {
      beforeRevision: before.revision,
      afterRevision: after.revision,
      changed: true,
    },
  } as TerminalLifecycleInspection;
  return { root, lifecycle, after };
}

it("plans one background knowledge job for a changed terminal turn with a v3 writer", async () => {
  const { root, lifecycle } = await changedTurn();
  const planned = await plannedTerminalRepositoryChange({
    root,
    endedIn: root,
    storage: storage(3),
    contextPayload: { observationId },
    lifecycle,
    turnEventId: "evt_0123456789abcdef0123456789abcdef",
    occurredAt: "2026-09-25T09:00:00.000Z",
  });
  expect(planned?.payload).toMatchObject({
    sourceKind: "terminal_turn",
    sourceEventId: "evt_0123456789abcdef0123456789abcdef",
    changedPathCount: 2,
    changedPaths: ["src/a.ts", "src/b.ts"],
  });
});

it("plans nothing without a v3 writer, a matching prepared snapshot, or a change", async () => {
  const { root, lifecycle } = await changedTurn();
  const base = {
    root,
    endedIn: root,
    contextPayload: { observationId },
    turnEventId: "evt_0123456789abcdef0123456789abcdef",
    occurredAt: "2026-09-25T09:00:00.000Z",
  };
  expect(
    await plannedTerminalRepositoryChange({ ...base, storage: storage(2), lifecycle }),
  ).toBeNull();
  expect(
    await plannedTerminalRepositoryChange({
      ...base,
      storage: storage(3),
      contextPayload: { observationId: "tobs_missingSnapshot" },
      lifecycle,
    }),
  ).toBeNull();
  expect(
    await plannedTerminalRepositoryChange({
      ...base,
      storage: storage(3),
      lifecycle: {
        repositoryChange: { ...lifecycle.repositoryChange, changed: false },
      } as TerminalLifecycleInspection,
    }),
  ).toBeNull();
});

it("records the change from the snapshot lifecycle inspection captured, without walking again", async () => {
  const { root, lifecycle, after } = await changedTurn();
  rememberLifecycleRepositorySnapshot(lifecycle, root, after);
  // A later edit would fail a fresh walk's revision check; the inspected snapshot is used instead.
  await writeFile(resolve(root, "src/c.ts"), "export const c = 1;\n");
  const planned = await plannedTerminalRepositoryChange({
    root,
    endedIn: root,
    storage: storage(3),
    contextPayload: { observationId },
    lifecycle,
    turnEventId: "evt_0123456789abcdef0123456789abcdef",
    occurredAt: "2026-09-25T09:00:00.000Z",
  });
  expect(planned?.payload.changedPaths).toEqual(["src/a.ts", "src/b.ts"]);
  // A snapshot of another root is never used.
  const other = { ...lifecycle } as TerminalLifecycleInspection;
  rememberLifecycleRepositorySnapshot(other, `${root}-elsewhere`, after);
  expect(
    await plannedTerminalRepositoryChange({
      root,
      endedIn: root,
      storage: storage(3),
      contextPayload: { observationId },
      lifecycle: other,
      turnEventId: "evt_0123456789abcdef0123456789abcdef",
      occurredAt: "2026-09-25T09:00:00.000Z",
    }),
  ).toBeNull();
});

/**
 * A turn prepared on `main` whose repository also holds `other`, a branch made before the turn that
 * changes `src/other.ts`. `end` gives the paths the turn is recorded to have changed.
 */
async function gitTurn() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-change-git-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args],
      { encoding: "utf8" },
    );
  const write = (path: string, content: string) => writeFile(resolve(root, path), content);
  git("init", "-q", "-b", "main");
  await mkdir(resolve(root, "src"));
  await write("src/a.ts", "export const a = 0;\n");
  await write("src/other.ts", "export const other = 1;\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", "other");
  await write("src/other.ts", "export const other = 2;\n");
  git("commit", "-q", "-am", "work from before the turn");
  git("checkout", "-q", "main");
  await write("src/a.ts", "export const a = 1;\n");
  git("commit", "-q", "-am", "the last work on main");
  // The reflog keeps whole seconds, so the turn starts in a later one than its setup.
  await new Promise((done) => setTimeout(done, 1100));
  const turnStartedAt = new Date();
  const before = await captureRepositorySnapshot(root);
  const prepared = { schemaVersion: 1 as const, observationId, ...before };
  await writePreparedRepositorySnapshot(root, prepared);
  const end = async () => {
    const after = await captureRepositorySnapshot(root);
    const lifecycle = {
      repositoryChange: {
        beforeRevision: before.revision,
        afterRevision: after.revision,
        changed: before.revision !== after.revision,
      },
    } as TerminalLifecycleInspection;
    rememberLifecycleRepositorySnapshot(lifecycle, root, after);
    return stoppedTurnPaths(root, prepared, lifecycle, turnStartedAt);
  };
  /** Ends the turn now and returns how a later reader judges it. */
  const endForLater = async () => {
    const after = await captureRepositorySnapshot(root);
    const at = new Date();
    // The next turn's commits fall in a later whole second of the reflog.
    await new Promise((done) => setTimeout(done, 1100));
    const head = Object.values(after.commits ?? {})[0] ?? null;
    const ended = { head, mergeHeads: after.mergeHeads ?? [], at };
    return () => turnChangedPaths({ root, before, after, turnStartedAt, end: ended });
  };
  return { root, git, write, end, endForLater };
}

it("counts no path a branch switch alone changed as the turn's (pli_c670f2c3)", async () => {
  const { git, end } = await gitTurn();
  git("checkout", "-q", "other");
  expect(await end()).toEqual([]);
});

it("counts the turn's commits and uncommitted edits beside a merge of older work", async () => {
  const { git, write, end } = await gitTurn();
  await write("src/a.ts", "export const a = 2;\n");
  git("commit", "-q", "-am", "the turn's commit");
  git("merge", "-q", "--no-edit", "other");
  await write("src/new.ts", "export const added = 1;\n");
  expect(await end()).toEqual(["src/a.ts", "src/new.ts"]);
});

it("counts a path whose merge conflict the turn resolved", async () => {
  const { git, write, end } = await gitTurn();
  await write("src/other.ts", "export const other = 3;\n");
  git("commit", "-q", "-am", "the turn's commit");
  expect(() => git("merge", "-q", "--no-edit", "other")).toThrow();
  await write("src/other.ts", "export const other = 4;\n");
  git("commit", "-q", "-am", "resolve the conflict");
  expect(await end()).toEqual(["src/other.ts"]);
});

/** A merge of `other`, which also brings in `src/merged.ts`, stops on a conflict in `src/other.ts`. */
async function conflictedMerge({ root, git, write }: Awaited<ReturnType<typeof gitTurn>>) {
  const elsewhere = `${root}-elsewhere`;
  roots.push(elsewhere);
  git("worktree", "add", "-q", elsewhere, "other");
  await writeFile(resolve(elsewhere, "src/merged.ts"), "export const merged = 1;\n");
  git("-C", elsewhere, "add", ".");
  git("-C", elsewhere, "commit", "-q", "-m", "more work elsewhere");
  // Published, so it is not the turn's although it is dated in it.
  git("update-ref", "refs/remotes/origin/other", "other");
  // On a branch the turn switched to, whose own version of the file conflicts.
  git("checkout", "-q", "-b", "mine", "main~1");
  await write("src/other.ts", "export const other = 3;\n");
  git("commit", "-q", "-am", "the turn's commit");
  expect(() => git("merge", "-q", "--no-edit", "other")).toThrow();
}

it("counts only the conflict while a merge waits for its commit (pli_c670f2c3)", async () => {
  const turn = await gitTurn();
  await conflictedMerge(turn);
  await turn.write("src/new.ts", "export const added = 1;\n");
  expect(await turn.end()).toEqual(["src/new.ts", "src/other.ts"]);
});

it.each([
  ["committed", ["commit", "-q", "-am", "the next turn's merge commit"]],
  ["gave up", ["merge", "--abort"]],
])("judges a turn that ended in a merge the next turn %s", async (_name, next) => {
  const turn = await gitTurn();
  await conflictedMerge(turn);
  const judge = await turn.endForLater();
  turn.git(...next);
  expect(await judge()).toEqual(["src/other.ts"]);
});

it("does not read a merge the next turn began as the ended turn's", async () => {
  const { git, write, endForLater } = await gitTurn();
  // The same bytes `other` holds, written by the turn itself.
  await write("src/other.ts", "export const other = 2;\n");
  const judge = await endForLater();
  git("checkout", "-q", "src/other.ts");
  git("merge", "-q", "--no-commit", "--no-ff", "other");
  expect(await judge()).toEqual(["src/other.ts"]);
});

/** Puts the checked-out commit on `main` elsewhere, as a pull request does, and pulls it back. */
function mergedElsewhere(git: (...args: string[]) => string, ...how: string[]) {
  const branch = git("branch", "--show-current").trim();
  const elsewhere = git("rev-parse", "--show-toplevel").trim() + "-elsewhere";
  roots.push(elsewhere);
  git("worktree", "add", "-q", "--detach", elsewhere, "main");
  git("-C", elsewhere, "merge", "-q", ...how, branch);
  if (how.includes("--squash")) git("-C", elsewhere, "commit", "-q", "-m", "squashed");
  const merged = git("-C", elsewhere, "rev-parse", "HEAD").trim();
  git("update-ref", `refs/remotes/origin/${branch}`, branch);
  git("update-ref", "refs/remotes/origin/main", merged);
  git("checkout", "-q", "main");
  git("merge", "-q", "--ff-only", "origin/main");
}

it.each([
  ["a merge commit", ["--no-ff", "--no-edit"]],
  ["a squash", ["--squash"]],
])("keeps the turn's commit after %s brought it back from main", async (_name, how) => {
  const { git, write, end } = await gitTurn();
  git("checkout", "-q", "-b", "mine");
  await write("src/a.ts", "export const a = 2;\n");
  git("commit", "-q", "-am", "the turn's commit");
  mergedElsewhere(git, ...how);
  expect(await end()).toEqual(["src/a.ts"]);
});

it("keeps a conflict the turn resolved after its merge came back from main", async () => {
  const { git, write, end } = await gitTurn();
  git("checkout", "-q", "-b", "mine");
  await write("src/other.ts", "export const other = 3;\n");
  await write("src/a.ts", "export const a = 2;\n");
  git("commit", "-q", "-am", "the turn's commit");
  expect(() => git("merge", "-q", "--no-edit", "other")).toThrow();
  await write("src/other.ts", "export const other = 4;\n");
  git("commit", "-q", "-am", "resolve the conflict");
  mergedElsewhere(git, "--no-ff", "--no-edit");
  expect(await end()).toEqual(["src/a.ts", "src/other.ts"]);
});

it("counts a published revert the turn made", async () => {
  const { git, end } = await gitTurn();
  git("revert", "--no-edit", "HEAD");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  expect(await end()).toEqual(["src/a.ts"]);
});

it("counts only the amendment of an older commit that came back from main", async () => {
  const { git, write, end } = await gitTurn();
  git("checkout", "-q", "other");
  await write("src/new.ts", "export const added = 1;\n");
  git("add", ".");
  git("commit", "-q", "--amend", "--no-edit");
  mergedElsewhere(git, "--no-ff", "--no-edit");
  expect(await end()).toEqual(["src/new.ts"]);
});

it("counts no file of an older branch the turn rebased and pulled back from main", async () => {
  const { git, end } = await gitTurn();
  git("checkout", "-q", "other");
  git("rebase", "-q", "main");
  mergedElsewhere(git, "--no-ff", "--no-edit");
  expect(await end()).toEqual([]);
});

it("judges an ended turn by its own end, not by what the next turn did since", async () => {
  const { git, write, endForLater } = await gitTurn();
  git("checkout", "-q", "other");
  await write("src/new.ts", "export const added = 1;\n");
  await write("src/empty.ts", "");
  const judge = await endForLater();
  // The next turn edits a file the switch brought in, commits, and removes this turn's file.
  await write("src/other.ts", "export const other = 3;\n");
  await write("src/a.ts", "export const a = 9;\n");
  git("rm", "-q", "--cached", "--ignore-unmatch", "src/new.ts");
  git("commit", "-q", "-am", "the next turn's commit");
  git("clean", "-q", "-f", "src");
  git("checkout", "-q", "main");
  expect(await judge()).toEqual(["src/empty.ts", "src/new.ts"]);
});

it("keeps an ended turn's own commit after the next turn moved on", async () => {
  const { git, write, endForLater } = await gitTurn();
  await write("src/a.ts", "export const a = 2;\n");
  git("commit", "-q", "-am", "the turn's commit");
  git("merge", "-q", "--no-edit", "other");
  const judge = await endForLater();
  git("reset", "-q", "--hard", "HEAD~1");
  expect(await judge()).toEqual(["src/a.ts"]);
});

it("reads a symbolic link and a deletion in an earlier commit as the snapshot does", async () => {
  const { root, git, endForLater } = await gitTurn();
  // A branch from before the turn, as its commit date says, replaces one file by a link.
  const old = {
    GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z",
  };
  await symlink("a.ts", resolve(root, "src/link.ts"));
  git("add", "src/link.ts");
  git("rm", "-q", "src/other.ts");
  const tree = git("write-tree").trim();
  const commit = execFileSync(
    "git",
    [
      "-C",
      root,
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@lervo.invalid",
      "commit-tree",
      tree,
      "-p",
      "main",
      "-m",
      "links",
    ],
    { encoding: "utf8", env: { ...process.env, ...old } },
  ).trim();
  git("reset", "-q", "--hard", commit);
  const judge = await endForLater();
  git("checkout", "-q", "main");
  expect(await judge()).toEqual([]);
});
