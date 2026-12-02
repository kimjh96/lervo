// Vitest setup: a forked test worker exits once the run that forked it is gone (pli_ac323b1f).
// Vitest's `forks` pool ends its workers with a signal, so a run that is killed, or whose terminal
// closes, never sends one, and its workers kept their tests, timers and memory alive. On
// 2026-12-02 nine such workers held about 36 GB of a 24 GB Mac. A forked worker loses its IPC
// channel when its parent dies, and is handed to another parent; either one ends it here.
export function exitWithOrphanedParent(
  target = process,
  { intervalMs = 2000, exit = (code) => process.exit(code) } = {},
) {
  if (typeof target.send !== "function") return false;
  const parent = target.ppid;
  target.once("disconnect", () => exit(1));
  const watch = setInterval(() => {
    if (target.ppid !== parent) exit(1);
  }, intervalMs);
  watch.unref();
  return true;
}

// Every test file runs this setup again in the same worker; one watch per process is enough.
const installed = Symbol.for("lervo.test-worker-orphan-exit");
if (!globalThis[installed]) {
  globalThis[installed] = true;
  exitWithOrphanedParent();
}
