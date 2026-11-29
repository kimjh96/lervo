import { constants } from "node:fs";
import { lstat, open, opendir } from "node:fs/promises";
import { resolve } from "node:path";

import {
  isOpenTerminalTurn,
  MAXIMUM_OPEN_TURN_MARKER_BYTES,
  MAXIMUM_OPEN_TURN_MARKERS,
  OPEN_TERMINAL_TURN_EXPIRY_MS,
  OPEN_TURN_MARKER_NAME,
  OPEN_TURN_MARKER_SEGMENTS,
  openTurnMarkerName,
  type OpenTerminalTurn,
} from "./terminal-open-turn-marker.js";
import { latestTranscriptActivity } from "./transcript-activity.js";

/**
 * ADR-0675: an open turn runs while its transcript, or a subagent transcript beside it, moved within
 * this window. A provider writes them at every message and tool result, and one tool call is
 * bounded near ten minutes, so a turn that wrote nothing for longer ended without a Stop or waits
 * for its owner.
 */
export const FOREGROUND_TURN_ACTIVITY_WINDOW_MS = 10 * 60_000;

/**
 * What the open-turn markers say about foreground work. `unreadable` means the markers could not
 * be read completely, so no turn can be ruled out.
 */
export type ForegroundTurnObservation =
  { coverage: "complete"; running: number; idle: number } | { coverage: "unreadable" };

async function markerDirectory(root: string): Promise<string | null> {
  let directory = root;
  for (const segment of OPEN_TURN_MARKER_SEGMENTS) {
    directory = resolve(directory, segment);
    const stats = await lstat(directory);
    if (!stats.isDirectory() || stats.isSymbolicLink()) return null;
  }
  return directory;
}

/** The marker's file, or undefined when its turn closed while the directory was read. */
async function readMarker(path: string): Promise<unknown> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const bytes = Buffer.alloc(MAXIMUM_OPEN_TURN_MARKER_BYTES + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > MAXIMUM_OPEN_TURN_MARKER_BYTES) return null;
    return JSON.parse(bytes.subarray(0, bytesRead).toString("utf8"));
  } finally {
    await handle.close();
  }
}

/**
 * The turn's latest observed activity: its prompt, or a later write to its transcript or to a file
 * its provider writes beside it, such as a subagent's transcript.
 */
async function lastActivity(marker: OpenTerminalTurn): Promise<number> {
  const opened = Date.parse(marker.openedAt);
  const transcript = marker.transcript?.path ?? marker.transcriptAbsent;
  if (transcript === undefined) return opened;
  return Math.max(opened, (await latestTranscriptActivity(marker.provider, transcript)) ?? opened);
}

/**
 * Reads the repository's open-turn markers without changing them. Hooks write a marker at each
 * prompt and remove it at Stop, so a lease, an idle conversation, or an expired marker is no
 * running turn.
 */
export async function observeForegroundTurns(
  root: string,
  now: Date,
): Promise<ForegroundTurnObservation> {
  let directory: string | null;
  try {
    directory = await markerDirectory(root);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { coverage: "complete", running: 0, idle: 0 }
      : { coverage: "unreadable" };
  }
  if (directory === null) return { coverage: "unreadable" };
  let running = 0;
  let idle = 0;
  let count = 0;
  try {
    for await (const entry of await opendir(directory)) {
      if (++count > MAXIMUM_OPEN_TURN_MARKERS) return { coverage: "unreadable" };
      if (!OPEN_TURN_MARKER_NAME.test(entry.name) || !entry.isFile())
        return { coverage: "unreadable" };
      const value = await readMarker(resolve(directory, entry.name));
      if (value === undefined) continue;
      if (
        !isOpenTerminalTurn(value) ||
        entry.name !== openTurnMarkerName(value.providerSessionDigest)
      )
        return { coverage: "unreadable" };
      if (now.getTime() - Date.parse(value.openedAt) > OPEN_TERMINAL_TURN_EXPIRY_MS) continue;
      if (now.getTime() - (await lastActivity(value)) <= FOREGROUND_TURN_ACTIVITY_WINDOW_MS)
        running += 1;
      else idle += 1;
    }
  } catch {
    return { coverage: "unreadable" };
  }
  return { coverage: "complete", running, idle };
}

/**
 * The default live-work probe of a resident's stages: a foreground turn that runs now. Markers
 * that cannot be read count as live work, and the foreground share still admits a bounded few
 * calls then (ADR-0675).
 */
export function foregroundWorkPending(
  repositoryRoot: string,
  now: () => Date = () => new Date(),
): () => Promise<boolean> {
  return async () => {
    const observation = await observeForegroundTurns(repositoryRoot, now());
    return observation.coverage === "unreadable" || observation.running > 0;
  };
}
