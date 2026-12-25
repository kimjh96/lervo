// One command at a time in a shared Rust build cache (ADE performance, "Build cache"). Every linked
// worktree builds into one directory, so the binaries a test starts, such as `lervo-session-host`,
// are the same files for all of them. Cargo's own lock covers a build, not the test run after it:
// one worktree's tests could start a binary another worktree had just rebuilt (Orin on #1132,
// pli_49a054d0). A command that uses the shared directory therefore runs under its lock, and
// another worktree's command waits for it.
//
// The lock is the operating system's (`lockf` on macOS, `flock` on Linux): it is released when its
// holder exits, however it exits, so no lock is ever left behind or taken over. A lock directory
// that a waiter took over once its holder had ended let two waiters each remove the other's fresh
// lock and both run (Orin on #1177).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { takeOver } from "./shared-target-owner.mjs";
import { workspaceOf } from "./shared-target.mjs";

/** Set for a command that runs under the lock of this directory, so its own commands do not wait on it. */
export const HOLDS = "LERVO_SHARED_TARGET_HELD";

/** The lock tool, how to run a command under it, and how to ask whether the lock is free now. */
function lockTool() {
  if (existsSync("/usr/bin/lockf"))
    return {
      run: (file, argv) => ["lockf", ["-k", file, ...argv]],
      free: (file) => ["lockf", ["-k", "-s", "-t", "0", file, "true"]],
    };
  const flock = spawnSync("sh", ["-c", "command -v flock"], { encoding: "utf8" });
  if (flock.status === 0)
    return {
      run: (file, argv) => ["flock", [file, ...argv]],
      free: (file) => ["flock", ["-n", file, "true"]],
    };
  return null;
}

/**
 * Runs `command` with `args` holding the lock of the build cache at `target`, waiting while another
 * command holds it, and answers `spawnSync`'s result. A command that already holds it, such as
 * `tauri build` that a bundle starts, runs at once. `waiting` hears once that the lock is held.
 */
export function runLocked(target, command, args, { env = process.env, waiting } = {}) {
  const inner = { ...env, [HOLDS]: target };
  const direct = () => spawnSync(command, args, { stdio: "inherit", env: inner });
  if (env[HOLDS] === target) return direct();
  const tool = lockTool();
  if (tool === null) {
    process.stderr.write(
      `No lockf or flock here; ${command} runs without the build cache's lock.\n`,
    );
    return direct();
  }
  mkdirSync(target, { recursive: true });
  const file = join(target, ".lervo-command.lock");
  const [probe, probeArgs] = tool.free(file);
  if (spawnSync(probe, probeArgs, { stdio: "ignore" }).status !== 0) waiting?.();
  const [locker, lockerArgs] = tool.run(file, [command, ...args]);
  return spawnSync(locker, lockerArgs, { stdio: "inherit", env: inner });
}

/**
 * Runs the script at `script` again under the lock of the build cache that `env` names, unless it
 * already holds it, and answers its exit code; null means the caller already holds the lock, or no
 * shared cache applies, so it goes on itself. A caller that goes on under the lock has the cache of
 * the worktree that `folder` is in, the script's own unless given (`shared-target-owner.mjs`): an
 * install holds the lock from one worktree and builds in another, so each script asks for its own.
 */
export function rerunHolding(script, argv, env, target, folder = dirname(script)) {
  if (target === undefined) return null;
  if (env[HOLDS] === target) {
    takeOver(target, workspaceOf(folder));
    return null;
  }
  const run = runLocked(target, process.execPath, [script, ...argv], {
    env,
    waiting: () => process.stderr.write(`Waiting for another worktree's command in ${target}.\n`),
  });
  return run.status ?? 1;
}
