import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

import { stopPastDeadline } from "@lervo/repository-knowledge";

const SYMLINK_MODE = "120000";

interface CommitFile {
  mode: string;
  object: string;
}

/** Streams one Git command's output to `read`, and fails when Git does. */
async function streamGit(
  root: string,
  args: readonly string[],
  stdin: string,
  read: (chunk: Buffer) => void,
): Promise<void> {
  const child = spawn("git", ["-C", root, ...args], { stdio: ["pipe", "pipe", "ignore"] });
  const exit = new Promise<number | null>((done, fail) => {
    child.once("error", fail);
    child.once("close", done);
  });
  // A Git that exits before reading its input fails by its exit code.
  child.stdin.on("error", () => undefined);
  child.stdin.end(stdin);
  child.stdout.on("data", read);
  const code = await exit;
  if (code !== 0) throw new Error(`git ${args[0]} ended with ${code ?? "a signal"}.`);
}

/** The commit's files at `paths`, by path. */
async function commitFiles(
  root: string,
  commit: string,
  paths: ReadonlySet<string>,
): Promise<Map<string, CommitFile>> {
  const chunks: Buffer[] = [];
  await streamGit(root, ["ls-tree", "-r", "-z", commit], "", (chunk) => chunks.push(chunk));
  const files = new Map<string, CommitFile>();
  for (const entry of Buffer.concat(chunks).toString("utf8").split("\0")) {
    const tab = entry.indexOf("\t");
    const path = entry.slice(tab + 1);
    if (tab < 0 || !paths.has(path)) continue;
    const [mode, type, object] = entry.slice(0, tab).split(" ");
    if (type === "blob") files.set(path, { mode: mode!, object: object! });
  }
  return files;
}

/**
 * The hash a repository snapshot gives each of `files`, in order. `git cat-file --batch` answers
 * each object as `<object> blob <size>`, its bytes, and a newline; the bytes are hashed as they
 * arrive, so a large file is never held whole.
 */
async function snapshotHashes(root: string, files: readonly CommitFile[]): Promise<string[]> {
  const hashes: string[] = [];
  let header = Buffer.alloc(0);
  let hash: ReturnType<typeof createHash> | null = null;
  let left = 0;
  const read = (chunk: Buffer) => {
    let rest = chunk;
    while (rest.length > 0) {
      if (hash === null) {
        const newline = rest.indexOf(0x0a);
        header = Buffer.concat([header, newline < 0 ? rest : rest.subarray(0, newline)]);
        if (newline < 0) return;
        rest = rest.subarray(newline + 1);
        left = Number(/ blob (\d+)$/u.exec(header.toString("utf8"))?.[1] ?? Number.NaN);
        header = Buffer.alloc(0);
        // Without its size the rest of the stream cannot be read; the count below reports it.
        if (Number.isNaN(left)) return;
        hash = createHash("sha256");
        if (files[hashes.length]?.mode === SYMLINK_MODE) hash.update("symlink\0");
      }
      const bytes = rest.subarray(0, left);
      hash.update(bytes);
      left -= bytes.length;
      rest = rest.subarray(bytes.length);
      if (left > 0 || rest.length === 0) return;
      hashes.push(`sha256:${hash.digest("hex")}`);
      hash = null;
      rest = rest.subarray(1);
    }
  };
  await streamGit(
    root,
    ["cat-file", "--batch"],
    files.map((file) => `${file.object}\n`).join(""),
    read,
  );
  if (hashes.length !== files.length)
    throw new Error("Git did not return every file of the commit.");
  return hashes;
}

/**
 * Which of `paths` differ between `files`, a repository snapshot's hashes, and `commit`. It reads
 * only the repository's objects, so what the checkout holds now does not matter. A file Git
 * converts at checkout, such as its line endings, has other bytes than its commit and reads as
 * differing. Past `deadlineAt` (`performance.now()`), it starts no further Git command.
 */
export async function pathsDifferingFromCommit(input: {
  root: string;
  commit: string;
  paths: readonly string[];
  files: Readonly<Record<string, string>>;
  deadlineAt: number | undefined;
}): Promise<Set<string>> {
  if (input.paths.length === 0) return new Set();
  stopPastDeadline(input.deadlineAt);
  const held = await commitFiles(input.root, input.commit, new Set(input.paths));
  const both = input.paths.filter((path) => held.has(path) && input.files[path] !== undefined);
  stopPastDeadline(input.deadlineAt);
  const hashes = await snapshotHashes(
    input.root,
    both.map((path) => held.get(path)!),
  );
  const same = new Set(both.filter((path, index) => hashes[index] === input.files[path]));
  return new Set(
    input.paths.filter(
      (path) => !same.has(path) && (held.has(path) || input.files[path] !== undefined),
    ),
  );
}

/**
 * The hash a repository snapshot of `commit` gives each of `paths` it holds; a path it does not
 * hold is left out. Past `deadlineAt` (`performance.now()`), it starts no further Git command.
 */
export async function commitFileHashes(input: {
  root: string;
  commit: string;
  paths: readonly string[];
  deadlineAt: number | undefined;
}): Promise<Record<string, string>> {
  if (input.paths.length === 0) return {};
  stopPastDeadline(input.deadlineAt);
  const held = [...(await commitFiles(input.root, input.commit, new Set(input.paths)))];
  stopPastDeadline(input.deadlineAt);
  const hashes = await snapshotHashes(
    input.root,
    held.map(([, file]) => file),
  );
  return Object.fromEntries(held.map(([path], index) => [path, hashes[index]!]));
}
