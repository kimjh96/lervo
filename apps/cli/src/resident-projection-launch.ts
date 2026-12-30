// How the process that refreshes health is started, by platform (ADR-1126).

/** A program and its arguments, as `spawn` takes them. */
export interface ProgramCall {
  command: string;
  args: string[];
}

/**
 * `-a` takes a program out of its parent's background band, and alone puts it at an app's
 * priority, before a command of the owner's shell. The utility clamp keeps it behind those.
 */
const AT_UTILITY_PRIORITY = ["/usr/sbin/taskpolicy", "-a", "-c", "utility"] as const;

/**
 * launchd runs the resident as background work, and every child inherits that band, which a busy
 * Mac gives next to no core. On macOS the refresh runs one band above it, which still yields to
 * whatever the owner runs. `taskpolicy` replaces itself with the program, so the process keeps its
 * ID and its channel.
 * Other platforms put a resident in no such band.
 */
export function projectionWorkerCall(
  program: ProgramCall,
  platform: NodeJS.Platform = process.platform,
): ProgramCall {
  if (platform !== "darwin") return program;
  const [command, ...args] = AT_UTILITY_PRIORITY;
  return { command, args: [...args, program.command, ...program.args] };
}
