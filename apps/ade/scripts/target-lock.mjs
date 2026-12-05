// One command at a time in a shared Rust build cache (ADE performance, "Build cache"). Every linked
// worktree builds into one directory, so the binaries a test starts, such as `lervo-session-host`,
// are the same files for all of them. Cargo's own lock covers a build, not the test run after it:
// one worktree's tests could start a binary another worktree had just rebuilt (Orin on #1132,
// pli_49a054d0). A command run through `with-shared-target.mjs` therefore holds this lock for its
// whole run, and another worktree's command waits for it.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** How often a waiting command looks at the lock again. */
const WAIT_STEP_MS = 500;
/** How long a lock without a holder's process ID may stand before it counts as left behind. */
const UNNAMED_STALE_MS = 10_000;

/** Whether process `pid` still runs; one this user may not signal runs too. */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** The holder's process ID, or null while it is not written yet or unreadable. */
function holderOf(lock) {
  try {
    const pid = Number.parseInt(readFileSync(join(lock, "pid"), "utf8"), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Whether the lock was left behind: its holder ended, or it never named one in time. */
function leftBehind(lock) {
  const holder = holderOf(lock);
  if (holder !== null) return !alive(holder);
  try {
    return Date.now() - statSync(lock).mtimeMs > UNNAMED_STALE_MS;
  } catch {
    return false;
  }
}

/**
 * Takes the lock of the build cache at `target` for this process and answers how to release it,
 * or null once `waitMs` passed while another running process holds it. A lock whose holder ended
 * is taken over. `waiting` hears the holder's process ID once, when the command has to wait.
 */
export function takeTargetLock(target, { waitMs = Number.POSITIVE_INFINITY, waiting } = {}) {
  mkdirSync(target, { recursive: true });
  const lock = join(target, ".lervo-command.lock");
  const started = Date.now();
  let told = false;
  for (;;) {
    try {
      mkdirSync(lock);
      writeFileSync(join(lock, "pid"), `${process.pid}\n`);
      return () => rmSync(lock, { recursive: true, force: true });
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
    if (leftBehind(lock)) {
      rmSync(lock, { recursive: true, force: true });
      continue;
    }
    if (Date.now() - started >= waitMs) return null;
    if (!told) {
      waiting?.(holderOf(lock));
      told = true;
    }
    sleep(WAIT_STEP_MS);
  }
}
