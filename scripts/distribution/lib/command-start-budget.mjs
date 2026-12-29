/**
 * The bytes a command may load before it does its own work, by the module its code starts from
 * (ADR-1102). Raise one only with a measured start time.
 */
export const COMMAND_START_MAXIMUM_BYTES = Object.freeze({
  // Every command: 100 KB when set.
  "apps/cli/src/main.ts": 512 * 1024,
  // The usage text, which the build puts in place of every command's: 46 KB when set.
  "apps/cli/src/cli-usage.ts": 256 * 1024,
  // `lervo terminal` before its subcommand: 24 KB when set.
  "apps/cli/src/terminal-command.ts": 256 * 1024,
  // An agent's own memory, read at the start of its work.
  "apps/cli/src/agent-memory-read-command.ts": 3 * 1024 * 1024,
});

/** Fails when a module's file, with every file it imports at once, is larger than its bound. */
export function assertCommandStartBudget(outputs, bounds = COMMAND_START_MAXIMUM_BYTES) {
  const byEntry = new Map(
    Object.entries(outputs).map(([path, { entryPoint }]) => [entryPoint, path]),
  );
  for (const [module, maximum] of Object.entries(bounds)) {
    const start = byEntry.get(module);
    if (start === undefined) throw new Error(`The runtime build has no file for ${module}.`);
    const bytes = loadedBytes(outputs, start);
    if (bytes > maximum)
      throw new Error(
        `${module} loads ${bytes} bytes at once, above its ${maximum}-byte bound. An import it reaches should load on use.`,
      );
  }
}

/** The bytes of one output and of every output it imports statically. */
function loadedBytes(outputs, start) {
  const loaded = new Set([start]);
  for (const path of loaded)
    for (const { external, kind, path: next } of outputs[path].imports)
      if (!external && kind === "import-statement") loaded.add(next);
  return [...loaded].reduce((bytes, path) => bytes + outputs[path].bytes, 0);
}
