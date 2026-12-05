// Runs a command in the shared Rust build cache's environment (`shared-target.mjs`), such as
// `node scripts/with-shared-target.mjs cargo test --workspace`. It is a file of its own that always
// runs: a module that ran only when started directly would compare its own path with the one Node
// was given, which a path with a space or a symbolic link makes differ, and it then did nothing and
// exited 0, so a check passed without running (Orin on #1132).
import { spawnSync } from "node:child_process";

import { join } from "node:path";

import { cargoEnvironment } from "./shared-target.mjs";
import { pruneDue } from "./shared-target-prune.mjs";
import { HOLDS, runLocked } from "./target-lock.mjs";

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
  // (`target-lock.mjs`).
  const run =
    target === undefined
      ? spawnSync(command, args, { stdio: "inherit", env })
      : runLocked(target, command, args, {
          env,
          waiting: () =>
            process.stderr.write(`Waiting for another worktree's command in ${target}.\n`),
        });
  if (run.error !== undefined) process.stderr.write(`${run.error.message}\n`);
  process.exitCode = run.status ?? 1;
}
