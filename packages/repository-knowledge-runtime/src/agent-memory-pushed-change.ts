// The files a pushed head changed and the ones its next push fixed (ADR-0896), as Git tells them.
// A read Git could not answer throws, so a lesson is never kept on fewer files than it is about.
import { git } from "./agent-memory-git.js";

async function answer(root: string, args: string[]): Promise<string> {
  const read = await git(root, args);
  if (!read.ok) throw new Error(`Git could not answer ${args[0]}`);
  return read.out;
}
const files = (out: string) => [...new Set(out.split("\0").filter((path) => path !== ""))];

/** Whether `tip` holds the commit. */
export async function holdsCommit(root: string, tip: string, commit: string): Promise<boolean> {
  return (await answer(root, ["rev-list", "--count", `${tip}..${commit}`])).trim() === "0";
}

/**
 * The files of the change the head ends, against the base as it was before it took the head: a
 * merged head differs from today's base in nothing. The commit's own files when that finds none.
 */
export async function changedFiles(
  root: string,
  commit: string,
  base: string | null,
): Promise<string[]> {
  const own = async () =>
    files(
      await answer(root, [
        "show",
        "--format=",
        "--name-only",
        "-z",
        "-m",
        "--first-parent",
        commit,
      ]),
    );
  if (base === null) return own();
  let before = base;
  if (await holdsCommit(root, base, commit)) {
    // The base's own commits, newest first, down to the last one that did not hold the head.
    const line = (await answer(root, ["rev-list", "--first-parent", base, `^${commit}`])).split(
      "\n",
    );
    const taken = line.filter((sha) => sha !== "").at(-1);
    if (taken === undefined) return own();
    before = `${taken}^1`;
  }
  const change = files(await answer(root, ["diff", "--name-only", "-z", `${before}...${commit}`]));
  return change.length > 0 ? change : own();
}

/** Every file the revision holds. */
export async function filesAt(root: string, revision: string): Promise<string[]> {
  return files(await answer(root, ["ls-tree", "-r", "--name-only", "-z", revision]));
}

/** The files the pushes after the head changed in its own line; none when `next` left that line. */
export async function fixedFiles(root: string, commit: string, next: string): Promise<string[]> {
  if (!(await holdsCommit(root, next, commit))) return [];
  return files(
    await answer(root, [
      "log",
      "--first-parent",
      "--no-merges",
      "--format=",
      "--name-only",
      "-z",
      `${commit}..${next}`,
    ]),
  );
}
