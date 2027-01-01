import { execFile } from "@lervo/bounded-process";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { gitOutput } from "../src/agent-memory-git.js";
import { readGroundTree, tipsSince } from "../src/agent-memory-ground-tree.js";
import {
  runAgentMemoryStep,
  readAgentMemoryStepFailures,
} from "../src/agent-memory-step-failures.js";
import { readGitObjects } from "../src/git-object-batch.js";
import { GitReadError } from "../src/git-read-error.js";
import { residentCycleFailure } from "../src/resident-cycle-failure.js";

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "lervo-git-read-"));
  execFileSync("git", ["init", "-q", root]);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const failureOf = (read: Promise<unknown>): Promise<unknown> =>
  read.then(
    () => null,
    (error: unknown) => error,
  );
const GONE = "0".repeat(40);

describe("a Git read that gave no answer", () => {
  it.each([
    ["agent_memory_ground_tree_unread", "git ls-tree", () => readGroundTree(root, GONE)],
    [
      "agent_memory_ground_log_unread",
      "git log",
      () => tipsSince(root, GONE, "2026-12-01T00:00:00Z"),
    ],
  ])("is told by its code, the command, and the exit code: %s", async (code, command, read) => {
    expect(residentCycleFailure(await failureOf(read()), root)).toEqual({
      code,
      detail: `${command} gave no answer: it ended with 128`,
    });
  });

  it("is told of an object batch too", async () => {
    const error = await failureOf(readGitObjects(join(root, "gone"), [GONE]));
    expect(residentCycleFailure(error, root)).toEqual({
      code: "git_objects_unread",
      detail: "git cat-file gave no answer: it ended with 128",
    });
  });

  it("says the system's code, and that its limit stopped it", async () => {
    const missing = await failureOf(promisify(execFile)("/lervo/no-such-program", []));
    expect(new GitReadError("x", "git log", missing).message).toBe(
      "git log gave no answer: it ended with ENOENT",
    );
    const slow = await failureOf(promisify(execFile)("/bin/sleep", ["30"], { timeout: 1_000 }));
    expect(new GitReadError("x", "git log", slow).message).toMatch(
      /^git log gave no answer: Lervo stopped it at its limit of 1000 ms/u,
    );
    expect(new GitReadError("x", "git log", null).message).toBe(
      "git log gave no answer: the system did not say how it ended",
    );
  }, 15_000);

  it("keeps the code first where a failing memory step is kept", async () => {
    await runAgentMemoryStep({
      root,
      step: "ground",
      now: new Date("2026-12-31T00:00:00Z"),
      run: () => gitOutput(root, ["ls-tree", GONE], "agent_memory_ground_tree_unread"),
      unkept: () => undefined,
    }).catch(() => undefined);
    expect((await readAgentMemoryStepFailures(root)).map(({ code }) => code)).toEqual([
      "agent_memory_ground_tree_unread: git ls-tree gave no answer: it ended with 128",
    ]);
  });
});
