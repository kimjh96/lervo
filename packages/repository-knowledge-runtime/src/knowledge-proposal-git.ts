// The Git boundary of offering stored document proposals (delivery.md "Proposals for repository
// documents"): what a checkout changes against its HEAD, the bytes its working tree holds, a
// three-way merge of base, those bytes, and a proposal, and the commit that last set a path. Only
// `writeWorkingFile` writes, and only when an agent asks to apply a proposal.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, lstat, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { recordSynchronousGitProcess } from "@lervo/repository-knowledge";

import { viewGit } from "./knowledge-store-view-git.js";

/** Runs Git and keeps its exit code; `git merge-file` reports conflicts as a positive code. */
function gitWithCode(root: string, args: string[]): Promise<{ code: number; stdout: Buffer }> {
  recordSynchronousGitProcess(args);
  return new Promise((resolveRun, reject) => {
    const child = spawn("git", ["-C", root, ...args], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    const out: Buffer[] = [];
    child.stdout!.on("data", (chunk: Buffer) => out.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => resolveRun({ code: code ?? -1, stdout: Buffer.concat(out) }));
  });
}

/** Paths the checkout changes against HEAD, staged or not, relative to its root. */
export async function checkoutChangedPaths(root: string): Promise<string[]> {
  const output = await viewGit(root, ["diff", "HEAD", "--name-only", "-z", "--no-renames"], "diff");
  return output.toString("utf8").split("\0").filter(Boolean);
}

/** The bytes the working tree holds at each path; a missing path or a link is absent. */
export async function workingFiles(
  root: string,
  paths: readonly string[],
): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for (const path of paths) {
    const stats = await lstat(join(root, path)).catch(() => null);
    if (stats?.isFile() === true) files.set(path, await readFile(join(root, path)));
  }
  return files;
}

/** Writes or deletes one working-tree file of the checkout; the agent commits it. */
export async function writeWorkingFile(
  root: string,
  path: string,
  bytes: Uint8Array | null,
): Promise<void> {
  const target = join(root, path);
  if (bytes === null) {
    await rm(target, { force: true });
    return;
  }
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
}

export type ThreeWayMerge = { status: "clean"; bytes: Uint8Array | null } | { status: "conflict" };

const same = (left: Uint8Array | null, right: Uint8Array | null) =>
  left === null || right === null ? left === right : Buffer.from(left).equals(Buffer.from(right));

/**
 * Merges `theirs` (a proposal) into `ours` (the checkout's bytes), both derived from `base`; `null`
 * is an absent document. A change on one side only takes that side; text changed on both sides is
 * merged by `git merge-file`, and an overlap, or a deletion against an edit, is a conflict.
 */
export async function mergeThreeWay(
  root: string,
  input: { base: Uint8Array | null; ours: Uint8Array | null; theirs: Uint8Array | null },
): Promise<ThreeWayMerge> {
  const { base, ours, theirs } = input;
  if (same(ours, base) || same(ours, theirs)) return { status: "clean", bytes: theirs };
  if (same(theirs, base)) return { status: "clean", bytes: ours };
  if (base === null || ours === null || theirs === null) return { status: "conflict" };
  const directory = await mkdtemp(join(tmpdir(), "lervo-proposal-merge-"));
  try {
    const [oursPath, basePath, theirsPath] = ["ours", "base", "theirs"].map((name) =>
      join(directory, name),
    ) as [string, string, string];
    await writeFile(oursPath, ours);
    await writeFile(basePath, base);
    await writeFile(theirsPath, theirs);
    const merged = await gitWithCode(root, ["merge-file", "-p", oursPath, basePath, theirsPath]);
    return merged.code === 0 ? { status: "clean", bytes: merged.stdout } : { status: "conflict" };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** The commit that last changed `path` on HEAD's history, or `null` when none did. */
export async function lastCommitOf(root: string, path: string): Promise<string | null> {
  const output = await viewGit(root, ["log", "-1", "--format=%H", "HEAD", "--", path], "log");
  const commit = output.toString("utf8").trim();
  return /^[a-f0-9]{40}$/u.test(commit) ? commit : null;
}

/**
 * A file in the repository's common Git directory, shared by every worktree of the checkout and
 * outside repository content.
 */
export async function commonGitPath(root: string, name: string): Promise<string> {
  const common = (await viewGit(root, ["rev-parse", "--git-common-dir"], "rev"))
    .toString("utf8")
    .trim();
  return join(isAbsolute(common) ? common : resolve(root, common), "lervo", name);
}
