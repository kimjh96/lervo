// A three-way merge of one document: a proposal's base, the bytes that stand now, and the proposal.
// It writes only temporary files outside any checkout.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type ThreeWayMerge = { status: "clean"; bytes: Uint8Array | null } | { status: "conflict" };

/** `git merge-file -p` exits with the number of conflicts, at most this; above it, it failed. */
const MAXIMUM_CONFLICTS = 127;

function mergeFile(directory: string, files: readonly string[]): Promise<ThreeWayMerge> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["-C", directory, "merge-file", "-p", ...files], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    const out: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve({ status: "clean", bytes: Buffer.concat(out) });
      else if (code !== null && code <= MAXIMUM_CONFLICTS) resolve({ status: "conflict" });
      else reject(new Error(`git merge-file failed (${code ?? "stopped by a signal"}).`));
    });
  });
}

function same(left: Uint8Array | null, right: Uint8Array | null): boolean {
  return left === null || right === null ? left === right : Buffer.compare(left, right) === 0;
}

/**
 * Merges what stands now (`ours`), such as a session's bytes, with a proposal (`theirs`) over the
 * proposal's base. `null` is an absent file. A deletion merges cleanly only where the base was left
 * as it was; anything else that disagrees about whether the file exists conflicts.
 */
export async function mergeThreeWays(
  base: Uint8Array | null,
  ours: Uint8Array | null,
  theirs: Uint8Array | null,
): Promise<ThreeWayMerge> {
  if (same(ours, theirs)) return { status: "clean", bytes: ours };
  if (same(base, ours)) return { status: "clean", bytes: theirs };
  if (same(base, theirs)) return { status: "clean", bytes: ours };
  if (ours === null || theirs === null) return { status: "conflict" };
  const directory = await mkdtemp(join(tmpdir(), "lervo-proposal-merge-"));
  try {
    const files = ["ours", "base", "theirs"].map((name) => join(directory, name));
    await Promise.all([
      writeFile(files[0]!, ours),
      writeFile(files[1]!, base ?? new Uint8Array()),
      writeFile(files[2]!, theirs),
    ]);
    return await mergeFile(directory, files);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
