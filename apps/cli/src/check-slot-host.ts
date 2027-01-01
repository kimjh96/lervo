// When a process of this host started (ADR-0717), so whoever watches one tells it from a later
// process that took the same ID.
import { execFileSync } from "node:child_process";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

import { processStart, processStartEnvironment, processStarts } from "./host-process-start.js";

/** How long `ps` may take, since the caller waits for it. */
const PROCESS_START_TIMEOUT_MS = 2_000;

/**
 * When a process started, to the second, or null when `ps` cannot say. Two processes that share an
 * ID one after the other never share it, so it tells a shell from a reused ID.
 */
export function hostProcessStartedAt(pid: number): string | null {
  try {
    const started = processStart(
      execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
        encoding: "utf8",
        env: processStartEnvironment(process.env),
        stdio: ["ignore", "pipe", "ignore"],
        timeout: PROCESS_START_TIMEOUT_MS,
      }),
    );
    return started === null ? null : new Date(started).toISOString();
  } catch {
    return null;
  }
}

/**
 * When each of `pids` started, to the second. One `ps` is asked of all of them and nothing waits
 * for it but the caller, so a resident that watches many programs goes on with its other work
 * (pli_51f7663a). A process `ps` does not name, or cannot say anything of in time, is absent.
 */
export async function hostProcessesStartedAt(
  pids: readonly number[],
): Promise<ReadonlyMap<number, string>> {
  if (pids.length === 0) return new Map();
  const printed = await promisify(execFile)("ps", ["-o", "pid=,lstart=", "-p", pids.join(",")], {
    encoding: "utf8",
    env: processStartEnvironment(process.env),
    timeout: PROCESS_START_TIMEOUT_MS,
  }).then(
    ({ stdout }) => stdout,
    // Nothing it named runs, or it could not say.
    () => "",
  );
  return new Map(
    [...processStarts(printed)].map(([pid, start]) => [pid, new Date(start).toISOString()]),
  );
}
