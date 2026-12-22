// ADR-0859: `lervo work tested` runs the program after `--` in the caller's checkout, as the person
// or agent would, and records the run as evidence for a `tests` check of a piece of work: the commit
// HEAD named, whether the checkout read the same before and after the run (that commit, no file
// changed, and no untracked file Git does not ignore), and how the run ended. The program's own
// output is passed through unchanged. A checkout that holds anything HEAD does not runs nothing,
// since its run would test no commit.
import { spawn } from "node:child_process";

import { CommandFailure } from "./command-error-output.js";
import { recordTestRun, type TestRun } from "./work-test-runs.js";
import { testRunEvidence } from "./work-tests-reader.js";
import { argumentsDigestOf, commandWordsOf } from "./work-run-store.js";
import { runGit } from "./workspace-base-git.js";

/** The work a run is evidence for, who ran it, and the program it runs. */
export interface TestedWorkInput {
  readonly root: string;
  readonly agentId: string;
  readonly itemId: string;
  readonly checkId: string;
  readonly program: readonly string[];
}

/** The caller's checkout: the full commit HEAD names, and the paths whose bytes HEAD does not hold. */
export interface TestedCheckout {
  readonly commit: string;
  readonly changed: readonly string[];
}

/** How the run ended: its exit code, or the signal that ended it. */
export interface TestRunEnd {
  readonly exitCode: number | null;
  readonly signal: string | null;
}

/** What the command reads and runs, replaceable in tests. */
export interface TestedWorkPorts {
  checkout(): Promise<TestedCheckout>;
  /** Runs the program; rejects when it could not start. */
  run(program: readonly string[]): Promise<TestRunEnd>;
  record(root: string, run: TestRun): Promise<void>;
  now(): Date;
}

/** How many changed paths a refusal names before it counts the rest. */
const NAMED_CHANGES = 5;

const failureText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Runs the program on the checkout's commit and records the run; the answer says what was recorded. */
export async function runTestedWork(
  input: TestedWorkInput,
  ports: TestedWorkPorts,
): Promise<{ readonly run: TestRun; readonly text: string }> {
  const before = await ports.checkout().catch((error: unknown) => {
    throw new CommandFailure(
      "work_tested_checkout_unreadable",
      `The checkout's commit could not be read, so nothing ran: ${failureText(error)}`,
    );
  });
  if (before.changed.length > 0) {
    const named = before.changed.slice(0, NAMED_CHANGES).join(", ");
    const rest = before.changed.length - NAMED_CHANGES;
    throw new CommandFailure(
      "work_tested_uncommitted",
      `${before.changed.length} file(s) differ from ${before.commit.slice(0, 12)} or are untracked (${named}${rest > 0 ? `, and ${rest} more` : ""}), so a run would test no commit. Commit or remove them, then run again.`,
    );
  }
  const started = ports.now();
  const end = await ports.run(input.program).catch((error: unknown) => {
    throw new CommandFailure(
      "work_tested_unstarted",
      `${input.program[0]} did not start, so nothing was recorded: ${failureText(error)}`,
    );
  });
  const finished = ports.now();
  // A checkout that cannot be read after the run is not known to have stayed on the commit.
  const after = await ports.checkout().then(
    (checkout) => ({ checkout, unread: null }),
    (error: unknown) => ({ checkout: null, unread: failureText(error) }),
  );
  const unchanged =
    after.checkout !== null &&
    after.checkout.commit === before.commit &&
    after.checkout.changed.length === 0;
  const run: TestRun = {
    at: started.toISOString(),
    itemId: input.itemId,
    checkId: input.checkId,
    agentId: input.agentId,
    commit: before.commit,
    unchanged,
    command: commandWordsOf(input.program),
    argumentsDigest: argumentsDigestOf(input.program),
    exitCode: end.exitCode,
    signal: end.signal,
    durationMs: Math.max(0, finished.getTime() - started.getTime()),
  };
  const { said, ref } = testRunEvidence(run);
  try {
    await ports.record(input.root, run);
  } catch (error) {
    throw new CommandFailure(
      "work_tested_unrecorded",
      `${said}, but the run was not recorded for ${input.itemId}: ${failureText(error)}`,
    );
  }
  const why =
    after.unread !== null
      ? ` The checkout could not be read after the run (${after.unread}), so the run is evidence for no commit.`
      : unchanged
        ? ""
        : ` The checkout changed during the run, so the run is evidence for no commit.`;
  return {
    run,
    text: `Recorded for ${input.checkId} of ${input.itemId}: ${said} (${ref}).${why}\n`,
  };
}

/** The ports of this process: the checkout at `cwd`, and the program run there with `environment`. */
export function testedWorkPorts(cwd: string, environment: NodeJS.ProcessEnv): TestedWorkPorts {
  return {
    checkout: async () => {
      const commit = await runGit(cwd, ["rev-parse", "--verify", "HEAD^{commit}"]);
      // Staged and unstaged changes to tracked files alike, and each untracked file Git does not
      // ignore: a committed check can load one, so a run beside it tests bytes no commit holds.
      // Both read the whole worktree with paths from its top, wherever in it the run starts: a
      // check run from a package directory can load a file outside it (Bora on #1926).
      const [tracked, untracked] = await Promise.all([
        runGit(cwd, ["diff", "--no-relative", "--name-only", "-z", "HEAD", "--"]),
        runGit(cwd, [
          "ls-files",
          "--others",
          "--exclude-standard",
          "--full-name",
          "-z",
          "--",
          ":/",
        ]),
      ]);
      const changed = `${tracked}\0${untracked}`.split("\0").filter((path) => path !== "");
      return { commit: commit.trim(), changed };
    },
    run: ([program, ...args]) =>
      new Promise((resolve, reject) => {
        const child = spawn(program!, args, { cwd, env: environment, stdio: "inherit" });
        child.once("error", reject);
        child.once("close", (exitCode, signal) => resolve({ exitCode, signal }));
      }),
    record: recordTestRun,
    now: () => new Date(),
  };
}
