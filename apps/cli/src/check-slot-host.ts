// When a shell started (ADR-0717), so a holder tells the shell it watches from a later process
// that took the same ID.
import { execFileSync } from "node:child_process";

/**
 * When a process started, as `ps` prints it, or null when `ps` cannot say. Two processes that
 * share an ID one after the other never share it, so it tells a shell from a reused ID.
 */
export function hostProcessStartedAt(pid: number): string | null {
  try {
    const started = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
    return started === "" ? null : started;
  } catch {
    return null;
  }
}
