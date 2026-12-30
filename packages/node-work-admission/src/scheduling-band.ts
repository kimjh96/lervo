// The band a program of the background service is scheduled in (ADR-1126, ADR-1151). launchd runs
// the resident as background work, and every child inherits that band, which a busy Mac gives next
// to no core.

/** A program and its arguments, as `spawn` takes them. */
export interface ProgramCall {
  command: string;
  args: string[];
}

/**
 * `utility` is one band above background and still behind a command of the owner's shell;
 * `application` is an app's own, before such a command.
 */
export type SchedulingBand = "utility" | "application";

/** `-a` takes a program out of its parent's background band; the clamp then holds it at utility. */
const TASK_POLICY = "/usr/sbin/taskpolicy";
const POLICY: Readonly<Record<SchedulingBand, readonly string[]>> = {
  utility: ["-a", "-c", "utility"],
  application: ["-a"],
};

/** Whether this platform puts a resident's children in a band a program can be taken out of. */
export function hasBackgroundBand(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "darwin";
}

/**
 * The call that starts `program` in `band`. `taskpolicy` replaces itself with the program, so the
 * process keeps its ID, its group, and its channel. Unchanged where no such band is.
 */
export function programInBand(
  program: ProgramCall,
  band: SchedulingBand,
  platform: NodeJS.Platform = process.platform,
): ProgramCall {
  return hasBackgroundBand(platform)
    ? { command: TASK_POLICY, args: [...POLICY[band], program.command, ...program.args] }
    : program;
}
