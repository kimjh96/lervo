// The memory of the window's web process while a scenario runs, as macOS charges it: `footprint`
// counts the graphics memory that `ps` leaves out of a process's resident size. On 2026-12-23 the
// conversation's kept layers filled 11.4 GB of it (pli_6e4f7888).
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const SAMPLE_INTERVAL_MS = 3_000;
/** Opening the conversation fills caches; its growth counts from here. */
const WARM_UP_MS = 12_000;
/** The samples each level is the median of. */
const LEVEL_SAMPLES = 3;
const MIB = 1024 * 1024;

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** The bytes `footprint -f bytes --noCategories` names, or null when it names none. */
export function footprintBytes(output) {
  const found = /footprint:\s+(\d+)\s*B/iu.exec(output);
  return found === null ? null : Number(found[1]);
}

/**
 * The level after the warm-up, the last level, how far apart they are, and the highest sample since
 * the warm-up, in MiB. With too few samples for two separate levels the growth and the highest are
 * null: unknown, never zero.
 */
export function memoryGrowth(samples) {
  const warm = samples.filter((sample) => sample.atMs >= WARM_UP_MS).map((sample) => sample.bytes);
  if (warm.length < 2 * LEVEL_SAMPLES) return { memoryGrowthMb: null, memoryHighestMb: null };
  const from = median(warm.slice(0, LEVEL_SAMPLES)) / MIB;
  const to = median(warm.slice(-LEVEL_SAMPLES)) / MIB;
  return {
    memoryStartMb: Math.round(from),
    memoryEndMb: Math.round(to),
    memoryGrowthMb: Math.round(to - from),
    memoryHighestMb: Math.round(Math.max(...warm) / MIB),
  };
}

/** Samples the process `pidOf` finds until `stop`, which answers the samples in order. */
export function watchMemory(pidOf) {
  const started = Date.now();
  const samples = [];
  let going = true;
  const sampling = (async () => {
    while (going) {
      const pid = pidOf();
      if (pid !== undefined) {
        // The process can end between the listing and the read; that sample is missing, not zero.
        const read = await run("footprint", [
          "--noCategories",
          "-f",
          "bytes",
          "-p",
          String(pid),
        ]).catch(() => null);
        const bytes = read === null ? null : footprintBytes(read.stdout);
        if (bytes !== null) samples.push({ atMs: Date.now() - started, bytes });
      }
      await new Promise((resolve) => setTimeout(resolve, SAMPLE_INTERVAL_MS));
    }
  })();
  return {
    async stop() {
      going = false;
      await sampling;
      return samples;
    },
  };
}
