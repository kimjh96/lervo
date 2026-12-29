// How the process that refreshes health is started, by platform (ADR-1126).

/** A program and its arguments, as `spawn` takes them. */
export interface ProgramCall {
  command: string;
  args: string[];
}

/** Gives a program the scheduling of an app started by hand, whatever its parent has. */
const LEAVE_BACKGROUND_BAND = ["/usr/sbin/taskpolicy", "-a"] as const;
/** The lowest share among programs of one band. */
const YIELD_TO_OTHERS = ["/usr/bin/nice", "-n", "19"] as const;

/**
 * launchd runs the resident as background work, and every child inherits that band, which a busy
 * Mac gives next to no core. On macOS the refresh leaves the band and yields inside the next one.
 * Both programs replace themselves with the next, so the process keeps its ID and its channel.
 * Other platforms put a resident in no such band.
 */
export function projectionWorkerCall(
  program: ProgramCall,
  platform: NodeJS.Platform = process.platform,
): ProgramCall {
  if (platform !== "darwin") return program;
  const [command, ...args] = [...LEAVE_BACKGROUND_BAND, ...YIELD_TO_OTHERS];
  return { command: command!, args: [...args, program.command, ...program.args] };
}
