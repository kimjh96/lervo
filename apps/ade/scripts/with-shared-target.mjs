// Runs a command in the shared Rust build cache's environment (`shared-target.mjs`), such as
// `node scripts/with-shared-target.mjs cargo test --workspace`. It is a file of its own that always
// runs: a module that ran only when started directly would compare its own path with the one Node
// was given, which a path with a space or a symbolic link makes differ, and it then did nothing and
// exited 0, so a check passed without running (Orin on #1132).
import { spawnSync } from "node:child_process";
import { basename, join } from "node:path";

import { cargoEnvironment } from "./shared-target.mjs";
import { pruneDue } from "./shared-target-prune.mjs";
import { HOLDS, runLocked, runOwning } from "./target-lock.mjs";

/** Whether the command is `cargo test`, whatever toolchain it names. */
const runsTests = (command, args) =>
  basename(command) === "cargo" && args.find((each) => !each.startsWith("+")) === "test";

/**
 * The folder a `cargo test` keeps its tests' temporary files in, which the run removes, so a failed
 * test leaves nothing either. Only tests get one: `tauri dev` starts programs that outlive it. It is
 * loaded when needed, since a command that runs no tests needs nothing outside these scripts.
 */
async function testRun(env) {
  const runs = await import("../../../scripts/quality/lib/test-run-directory.mjs");
  const run = await runs.startTestRun();
  const own = { ...env };
  runs.useTestRunDirectory(run.directory, own);
  return { env: own, end: run.end };
}

const [command, ...args] = process.argv.slice(2);
if (command === undefined) {
  process.stderr.write("Name the command to run, such as `cargo test`.\n");
  process.exitCode = 2;
} else {
  const env = cargoEnvironment(process.cwd());
  const target = env.CARGO_TARGET_DIR;
  // At most once a day the shared cache drops what no worktree uses, under its lock; a prune that
  // fails holds up no build (`shared-target-prune.mjs`).
  if (target !== undefined && env[HOLDS] !== target && pruneDue(target))
    runLocked(
      target,
      process.execPath,
      [join(import.meta.dirname, "prune-shared-target.mjs"), target],
      {
        env,
      },
    );
  // The whole command holds the build cache, so its tests run the binaries it built
  // (`target-lock.mjs`), and Cargo builds the worktree it runs in.
  const tests = runsTests(command, args) ? await testRun(env) : null;
  const commandEnv = tests?.env ?? env;
  const run =
    target === undefined
      ? spawnSync(command, args, { stdio: "inherit", env: commandEnv })
      : runOwning(target, command, args, commandEnv, process.cwd());
  await tests?.end();
  if (run.error !== undefined) process.stderr.write(`${run.error.message}\n`);
  process.exitCode = run.status ?? 1;
}
