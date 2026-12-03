import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { turnAuthoredFiles } from "../src/terminal-turn-authored-files.js";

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
    hashes[name] = createHash("sha256")
      .update(await readFile(join(root, name)))
      .digest("hex");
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

async function authored(input: Awaited<ReturnType<typeof repository>>, head: string | null) {
  const afterFiles = await files(input.root);
  const bound = await turnAuthoredFiles({
    root: input.root,
    preparedHead: head,
    turnStartedAt: input.turnStartedAt,
    beforeFiles: input.beforeFiles,
    afterFiles,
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

  it("does not bind what another checkout committed during the turn and the turn merged", async () => {
    // pli_a833ba95: another agent's work merged to main while the turn ran has a commit date after
    // the turn began, but this checkout's reflog never created it.
    const repo = await repository();
    const elsewhere = `${repo.root}-elsewhere`;
    roots.push(elsewhere);
    await git(repo.root, ["worktree", "add", "-q", elsewhere, "other"]);
    await writeFile(join(elsewhere, "e.ts"), "export const e = 1;\n");
    await git(elsewhere, ["add", "e.ts"]);
    await git(elsewhere, ["commit", "-q", "-m", "another agent's work, during the turn"]);
    await git(repo.root, ["merge", "-q", "--no-edit", "other"]);
    await writeFile(join(repo.root, "a.md"), "# A, revised\n");
    await git(repo.root, ["commit", "-q", "-am", "the turn's change"]);
    expect(await authored(repo, repo.preparedHead)).toEqual(["a.md"]);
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

  it("binds every change, as before, when the checkout had no Git head", async () => {
    const repo = await repository();
    await git(repo.root, ["checkout", "-q", "other"]);
    expect(await authored(repo, null)).toEqual(["c.ts"]);
  });
});
