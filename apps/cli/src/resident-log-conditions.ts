import type { ResidentActivityReading } from "@lervo/repository-knowledge-runtime";

/**
 * What the Mac and the resident process were doing when a log line was written. A Git time limit
 * alone cannot say whether Git was slow by itself or the Mac was busy; these values can be compared
 * with the same ones on completed cycles.
 */
export interface ResidentLogConditions {
  /** The host's one-minute load average; null when it could not be read (unknown). */
  loadAverage: number | null;
  /** This process's cycles; null when they could not be read (unknown). */
  cycles: ResidentActivityReading | null;
}

function readOrNull<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/** Reads the conditions for one line. A failed read is unknown and never costs the line. */
export function residentLogConditions(ports: {
  /** The one-, five- and fifteen-minute load averages, as `os.loadavg` returns them. */
  readLoad: () => readonly number[];
  readCycles: () => ResidentActivityReading;
}): ResidentLogConditions {
  const load = readOrNull(ports.readLoad)?.[0];
  return {
    loadAverage: load !== undefined && Number.isFinite(load) ? Math.round(load * 100) / 100 : null,
    cycles: readOrNull(ports.readCycles),
  };
}

/** The conditions as the end of a text line; an unread value is written as `unknown`. */
export function residentLogConditionsText(conditions: ResidentLogConditions): string {
  const { loadAverage, cycles } = conditions;
  return `[load ${loadAverage ?? "unknown"}, cycles running ${cycles?.running ?? "unknown"}, waiting ${cycles?.waiting ?? "unknown"}]`;
}
