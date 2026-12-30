// How the process that refreshes health is started, by platform (ADR-1126).
import { programInBand, type ProgramCall } from "@lervo/node-work-admission";

export type { ProgramCall };

/** One band above the resident's own, which still yields to whatever the owner runs. */
export function projectionWorkerCall(
  program: ProgramCall,
  platform: NodeJS.Platform = process.platform,
): ProgramCall {
  return programInBand(program, "utility", platform);
}
