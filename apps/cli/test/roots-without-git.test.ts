// pli_642b0e75: a linked worktree whose repository is not known opened an event store of its own,
// which nothing reads and which goes with the worktree.
import { execFile } from "node:child_process";
import { appendFile, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";

import { registerAgent } from "@lervo/agent-workforce";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";
import { afterEach, describe, expect, it, vi } from "vitest";

import { requestDecisionComparisons } from "../src/decision-comparison-checkout.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import {
  resolveCommandRoots,
  resolveTerminalRoots,
  terminalRootsWithin,
} from "../src/terminal-roots.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { mutateWorkforceState } from "../src/workforce-mutation.js";
import { writtenTextAtStop } from "../src/written-text-stop.js";

const run = promisify(execFile);
const UNANSWERED = { code: "coordination_git_unanswered" };
const REFUSES = "exit 128";
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryDirectory(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lervo-roots-without-git-")));
  roots.push(root);
  return root;
}

const git = (cwd: string, ...args: string[]) =>
  run("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=T", ...args], { cwd });

/** An initialized project that keeps its event store, and a linked worktree of it. */
async function repository() {
  const base = await temporaryDirectory();
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", join(base, "state"));
  const main = join(base, "main");
  await git(base, "init", "-q", "--initial-branch", "main", main);
  await applyInitPlan(await createInitPlan({ root: main }));
  await git(main, "add", "-A");
  await git(main, "commit", "-q", "-m", "base");
  const opened = await openProjectStorage(main);
  const events = opened.paths.eventDatabase;
  await opened.close();
  const worktree = join(base, "worktree");
  await git(main, "worktree", "add", "-q", "-b", "work", worktree);
  const store = events.replace(main, worktree);
  return { main, worktree, store, count: () => countEvents(main) };
}

async function countEvents(root: string): Promise<number> {
  const storage = await openProjectStorage(root);
  try {
    return storage.events.latest()?.seq ?? 0;
  } finally {
    await storage.close();
  }
}

const hasNoStore = (store: string) =>
  expect(lstat(store)).rejects.toMatchObject({ code: "ENOENT" });

/** Puts `script` in Git's place, or nothing at all, and forgets what an earlier Git answered. */
async function gitThat(script: string | null, main: string): Promise<void> {
  const directory = await temporaryDirectory();
  if (script !== null)
    await writeFile(join(directory, "git"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  // Beside it only the system's own programs, such as the shell, without a Git.
  vi.stubEnv("PATH", script === null ? directory : [directory, "/bin"].join(delimiter));
  await appendFile(join(main, ".git/config"), "\n");
}

describe.skipIf(process.platform === "win32")("a linked worktree Git does not answer for", () => {
  it.each([
    ["could not start", null],
    ["was stopped", "kill -9 $$"],
  ])("records in its repository when Git %s, as its files say", async (_, script) => {
    const { main, worktree, store } = await repository();
    await gitThat(script, main);
    const expected = { executionRoot: worktree, evidenceRoot: main, reason: "linked_worktree" };
    expect(await resolveTerminalRoots(worktree)).toEqual(expected);
    expect(await resolveCommandRoots(worktree)).toEqual(expected);
    await hasNoStore(store);
  });

  it("opens no store of its own when Git refuses, and every way in fails with the code", async () => {
    const { main, worktree, store } = await repository();
    await gitThat(REFUSES, main);
    await expect(resolveTerminalRoots(worktree)).rejects.toMatchObject(UNANSWERED);
    await expect(resolveCommandRoots(worktree)).rejects.toMatchObject(UNANSWERED);
    await expect(terminalRootsWithin(worktree)).rejects.toMatchObject(UNANSWERED);
    const operation = vi.fn(async () => undefined);
    await expect(mutateWorkforceState(worktree, operation)).rejects.toMatchObject(UNANSWERED);
    expect(operation).not.toHaveBeenCalled();
    await hasNoStore(store);
  });

  it.each(["UserPromptSubmit", "Stop"])(
    "says on the error output that a %s left no record, and makes none in the worktree",
    async (hook_event_name) => {
      const { main, worktree, store } = await repository();
      await gitThat(REFUSES, main);
      const said: string[] = [];
      const code = await runTerminalHookCommand(
        ["--provider", "claude", "--contract", "2"],
        {
          cwd: worktree,
          stdout: () => undefined,
          stderr: (line) => void said.push(line),
          stdin: async () =>
            JSON.stringify({ hook_event_name, session_id: "session", prompt: "words" }),
        },
        { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
      );
      expect(code).toBe(0);
      expect(said.join("")).toContain("could not record");
      await hasNoStore(store);
    },
  );

  it("says that the checks of a turn's end did not run, instead of passing them", async () => {
    const { main, worktree } = await repository();
    await gitThat(REFUSES, main);
    expect(
      await requestDecisionComparisons({
        workingDirectory: worktree,
        scope: "working_tree",
        now: new Date(),
      }),
    ).toContain("decision_comparison_not_requested");
    const said: string[] = [];
    const io = { cwd: worktree, stderr: (line: string) => void said.push(line) };
    await writtenTextAtStop(io, "claude", "session", undefined, false);
    expect(said).toHaveLength(1);
  });
});

describe("a linked worktree of a known repository", () => {
  it("sends the events of its workforce commands to the repository", async () => {
    const { worktree, store, count } = await repository();
    const before = await count();
    await mutateWorkforceState(worktree, (recordEvent) =>
      registerAgent({ repositoryRoot: worktree, roleId: "researcher", recordEvent }),
    );
    expect(await count()).toBeGreaterThan(before);
    await hasNoStore(store);
  });

  it("is not taken for one of an unregistered repository when the registry cannot be read", async () => {
    const { main, worktree, store } = await repository();
    await rm(store.replace(worktree, main));
    expect((await resolveTerminalRoots(worktree)).reason).toBe("linked_worktree_unregistered");
    const registry = defaultRepositoryRegistryPath();
    await mkdir(dirname(registry), { recursive: true });
    await writeFile(registry, "not a registry");
    await expect(resolveTerminalRoots(worktree)).rejects.toThrow();
    await hasNoStore(store);
  });
});
