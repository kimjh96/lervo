/**
 * Which resident wrote a log line, and when. A host log outlives any one resident: an upgrade
 * starts a new process that appends to the same file, so every cycle and failure line names its
 * time, its process, and the CLI version that process runs.
 */
export interface ResidentLogStamp {
  /** ISO 8601 time the line is written. */
  at: string;
  pid: number;
  /** The version the process started with; null when it could not be read (unknown). */
  cliVersion: string | null;
}

/**
 * Stamps for one resident process. The version is read once: a running process keeps the code it
 * started with, whatever a later upgrade installs beside it.
 */
export function residentLogStamper(ports: {
  now: () => Date;
  pid: number;
  readVersion: () => string;
}): () => ResidentLogStamp {
  let cliVersion: string | null;
  try {
    cliVersion = ports.readVersion();
  } catch {
    cliVersion = null;
  }
  return () => ({ at: ports.now().toISOString(), pid: ports.pid, cliVersion });
}

/** A text line led by its stamp; an unread version is written as `unknown`, never omitted. */
export function stampedTextLine(stamp: ResidentLogStamp, line: string): string {
  return `${stamp.at} pid ${stamp.pid} lervo ${stamp.cliVersion ?? "unknown"} ${line}`;
}
