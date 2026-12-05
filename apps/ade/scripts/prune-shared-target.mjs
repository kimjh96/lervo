// Prunes the shared Rust build cache under its lock (`shared-target-prune.mjs`). The wrapper runs
// it at most once a day; run it by hand with `pnpm --filter @lervo/ade prune:shared-target`.
import { fileURLToPath } from "node:url";

import { sharedTargetDir } from "./shared-target.mjs";
import { pruneSharedTarget } from "./shared-target-prune.mjs";
import { rerunHolding } from "./target-lock.mjs";

const target = process.argv[2] ?? sharedTargetDir(process.cwd());
if (target === undefined) {
  process.stdout.write("No shared build cache here: this checkout builds into its own target.\n");
} else {
  const held = rerunHolding(fileURLToPath(import.meta.url), [target], process.env, target);
  if (held !== null) process.exitCode = held;
  else {
    const gib = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
    const { before, after, caches, units } = pruneSharedTarget(target);
    process.stdout.write(
      `Pruned ${target}: ${gib(before)} to ${gib(after)}; dropped ${caches} incremental ` +
        `cache(s) and ${units} unit(s) gone unused.\n`,
    );
  }
}
