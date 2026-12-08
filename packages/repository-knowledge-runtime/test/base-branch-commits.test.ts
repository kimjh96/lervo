// ADR-0704 on a real Git repository: how `remote..local` splits into Lervo's commits and the
// owner's, which of the owner's the remote already holds by content, and that one `git log` reads
// the whole range however many commits it holds.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { baseBranchCommits } from "../src/base-branch-commits.js";
import { KNOWLEDGE_OUTPUT_COMMIT_IDENTITY } from "../src/knowledge-output-commit.js";

const roots: string[] = [];
const trace = process.env.GIT_TRACE;
afterEach(async () => {
  if (trace === undefined) delete process.env.GIT_TRACE;
  else process.env.GIT_TRACE = trace;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const OWNER = {
  GIT_AUTHOR_NAME: "Owner",
  GIT_AUTHOR_EMAIL: "owner@example.invalid",
  GIT_COMMITTER_NAME: "Owner",
  GIT_COMMITTER_EMAIL: "owner@example.invalid",
};
const lervo = KNOWLEDGE_OUTPUT_COMMIT_IDENTITY as unknown as Record<string, string>;
const REMOTE = "refs/remotes/origin/main";

function git(cwd: string, args: string[], env: Record<string, string> = OWNER): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
}

/** Writes the files, removes the `null` ones, and commits them as one commit. */
async function commit(
  cwd: string,
  files: Record<string, string | null>,
  env: Record<string, string> = OWNER,
): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) git(cwd, ["rm", "--quiet", path], env);
    else {
      await writeFile(join(cwd, path), content);
      git(cwd, ["add", path], env);
    }
  }
  git(cwd, ["commit", "--quiet", "--no-verify", "-m", "change"], env);
  return git(cwd, ["rev-parse", "HEAD"]);
}

/** A checkout on `main` whose remote copy is a branch that starts at the same commit. */
async function checkout(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-base-commits-"));
  roots.push(root);
  git(root, ["init", "--quiet", "--initial-branch=main"]);
  await commit(root, { "a.md": "a\n" });
  git(root, ["update-ref", REMOTE, "HEAD"]);
  return root;
}

/** Commits on the remote copy alone, as another clone's merge would, and comes back to `main`. */
async function onRemote(root: string, files: Record<string, string | null>): Promise<void> {
  git(root, ["checkout", "--quiet", "--detach", REMOTE]);
  await commit(root, files);
  git(root, ["update-ref", REMOTE, "HEAD"]);
  git(root, ["checkout", "--quiet", "main"]);
}

it("names the owner's commits the remote already holds by content, apart from Lervo's", async () => {
  const root = await checkout();
  const first = await commit(root, { "a.md": "two\n" });
  const own = await commit(root, { "lervo.md": "lervo\n" }, lervo);
  const second = await commit(root, { "c.md": "c\n" });
  // A squash merge landed both of the owner's changes; Lervo's commit is not on the remote.
  await onRemote(root, { "a.md": "two\n", "c.md": "c\n" });
  expect(await baseBranchCommits(root, REMOTE, "main")).toEqual({
    lervo: [
      { sha: own, committerDate: git(root, ["log", "-1", "--date=raw", "--format=%cd", own]) },
    ],
    other: [],
    landed: [first, second],
  });
});

it("keeps an owner's commit whose change the remote lacks", async () => {
  const root = await checkout();
  const mine = await commit(root, { "a.md": "mine\n" });
  await onRemote(root, { "b.md": "b\n" });
  expect(await baseBranchCommits(root, REMOTE, "main")).toEqual({
    lervo: [],
    other: [mine],
    landed: [],
  });
});

it("compares both paths of a rename, so a remote that still holds the old one keeps the commit", async () => {
  const root = await checkout();
  // The owner moved a.md to b.md; the remote has b.md with the same bytes but still holds a.md.
  const moved = await commit(root, { "a.md": null, "b.md": "a\n" });
  await onRemote(root, { "b.md": "a\n" });
  expect(await baseBranchCommits(root, REMOTE, "main")).toMatchObject({
    other: [moved],
    landed: [],
  });
});

it("reads a range of many owner commits with one git log and no Git process per commit", async () => {
  const root = await checkout();
  const files: Record<string, string> = {};
  const owned: string[] = [];
  for (let index = 0; index < 12; index += 1) {
    files[`f${index}.md`] = `${index}\n`;
    owned.push(await commit(root, { [`f${index}.md`]: `${index}\n` }));
  }
  await onRemote(root, files);
  const log = join(root, "..", `${root.split("/").at(-1)}.trace`);
  roots.push(log);
  process.env.GIT_TRACE = log;
  expect(await baseBranchCommits(root, REMOTE, "main")).toMatchObject({
    other: [],
    landed: owned,
  });
  const commands = (await readFile(log, "utf8"))
    .split("\n")
    .flatMap((line) => /trace: built-in: git (\S+)/.exec(line)?.[1] ?? []);
  expect(commands).toEqual(["log", "diff"]);
});

it("refuses a path that opens like a commit header instead of reading the range without it", async () => {
  const root = await checkout();
  await commit(root, { "\u0001odd.md": "odd\n" });
  await expect(baseBranchCommits(root, REMOTE, "main")).rejects.toThrow(/header not read/);
});

it("keeps an owner's root commit the remote lacks, whatever the repository sets log.showRoot to", async () => {
  const root = await checkout();
  // Without its paths, a root commit would look like one that changes nothing and count as landed.
  git(root, ["config", "log.showRoot", "false"]);
  git(root, ["checkout", "--quiet", "--orphan", "fresh"]);
  git(root, ["rm", "--quiet", "-r", "--cached", "."]);
  const fresh = await commit(root, { "z.md": "z\n" });
  expect(await baseBranchCommits(root, REMOTE, "fresh")).toEqual({
    lervo: [],
    other: [fresh],
    landed: [],
  });
});
