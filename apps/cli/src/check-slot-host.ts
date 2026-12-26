// When a process of this host started (ADR-0717), so whoever watches one tells it from a later
// process that took the same ID.
import { execFileSync } from "node:child_process";

import { processStart, processStartEnvironment } from "./host-process-start.js";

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
