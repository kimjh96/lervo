import { writeCommandError } from "./command-error-output.js";
import { prefetchResidentProjections } from "./resident-projection-prefetch.js";
import { serveResidentProjections } from "./resident-projection-worker.js";
import type { CliIo } from "./types.js";

/** `lervo knowledge worker --projections`, which a resident starts (pli_6f743315). */
export async function runResidentProjectionWorker(io: CliIo): Promise<number> {
  try {
    await serveResidentProjections(prefetchResidentProjections);
  } catch (error) {
    writeCommandError(io, error, {});
    return 1;
  }
  // The resident is gone, and nobody reads what a refresh or a scan under way would still write.
  process.exit(0);
}
