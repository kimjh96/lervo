import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { stopPastDeadline, WorkDeadlineExceededError } from "@lervo/repository-knowledge";

import { gitTimeLimit } from "./terminal-commit-file-hashes.js";

const run = promisify(execFile);

/**
 * Runs one Git command in `root`. Past `deadlineAt` (`performance.now()`), it starts none, stops one
 * still running, and throws `WorkDeadlineExceededError`, so no Git step of a bounded turn end, a hung
 * one included, outlives the bound. `stdin` may name the encoding its output is read in.
 */
export async function turnGit(
  root: string,
  args: string[],
  deadlineAt: number | undefined,
  stdin?: string | { input: string; encoding: BufferEncoding },
): Promise<string> {
  stopPastDeadline(deadlineAt);
  const { input, encoding } =
    typeof stdin === "object" ? stdin : { input: stdin, encoding: "utf8" as const };
  const running = run("git", ["-C", root, ...args], {
    encoding,
    maxBuffer: 32 * 1024 * 1024,
    ...gitTimeLimit(deadlineAt),
  });
  if (input !== undefined) {
    // A Git that exits before reading its input fails the command itself, which `running` reports.
    running.child.stdin?.on("error", () => undefined);
    running.child.stdin?.end(input);
  }
  try {
    return (await running).stdout;
  } catch (error) {
    // Only the time limit kills it; Git's own failure carries its exit code instead.
    if ((error as { killed?: boolean }).killed === true)
      throw new WorkDeadlineExceededError({ cause: error });
    throw error;
  }
}

/**
 * What Git answered; null when a command of it failed or did not end in time, which says nothing of
 * the repository. Any other error is not Git's and is thrown.
 */
export async function unlessGitFails<Answer>(answer: Promise<Answer>): Promise<Answer | null> {
  try {
    return await answer;
  } catch (error) {
    // Node names the command it ran in every failure of one.
    const ran = error instanceof Error && "cmd" in error;
    if (ran || error instanceof WorkDeadlineExceededError) return null;
    throw error;
  }
}

/** One step of a ref in its reflog; the time is in the reflog's whole seconds. */
export interface RefStep {
  hash: string;
  time: number;
  subject: string;
}

/** The steps of `ref`, newest first; none when Git keeps no reflog for it. */
export async function refSteps(
  root: string,
  ref: string,
  deadlineAt: number | undefined,
): Promise<RefStep[]> {
  const output = await turnGit(
    root,
    ["reflog", "show", "--date=unix", "--format=%H%x00%gd%x00%gs", ref],
    deadlineAt,
  );
  return output.split("\n").map((line) => {
    const [hash = "", selector = "", subject = ""] = line.split("\0");
    return { hash, time: Number(/@\{(\d+)\}$/u.exec(selector)?.[1]), subject };
  });
}
