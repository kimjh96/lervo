// The launch records an open conversation lost only because the host's bound was full (ADR-0678):
// host-local, owner-only notes beside the records, so a member missing from a conversation again
// can be traced to its cause. Identifiers only, as in the records themselves.
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

/** The notes kept; the oldest leave first. */
export const HOSTED_LAUNCH_EVICTION_NOTES = 32;
const MAX_FILE_BYTES = 64 * 1024;

/** One record that left an open conversation. */
export interface HostedLaunchEviction {
  /** When the record left. */
  readonly at: string;
  /** The conversation it took part in, and the workspace it named. */
  readonly conversationId: string;
  readonly workspaceId: string;
  readonly agentId: string | null;
  /** Whether it was the conversation's lead record: then the conversation no longer lists. */
  readonly lead: boolean;
}

/** `hosted-launch-evictions.json`, beside the records file at `recordsPath`. */
export function hostedLaunchEvictionsPath(recordsPath: string): string {
  return resolve(dirname(recordsPath), "hosted-launch-evictions.json");
}

function isEviction(value: unknown): value is HostedLaunchEviction {
  if (value === null || typeof value !== "object") return false;
  const note = value as Record<string, unknown>;
  return (
    ["at", "conversationId", "workspaceId"].every((key) => typeof note[key] === "string") &&
    (note.agentId === null || typeof note.agentId === "string") &&
    typeof note.lead === "boolean"
  );
}

/** The kept notes, oldest first; none when the file is absent, and null when it does not read. */
export async function hostedLaunchEvictions(
  recordsPath: string,
): Promise<HostedLaunchEviction[] | null> {
  const file = await readPrivateJsonFile(hostedLaunchEvictionsPath(recordsPath), MAX_FILE_BYTES);
  if (file.status === "absent") return [];
  const notes =
    file.status === "read" ? (file.value as { evictions?: unknown } | null)?.evictions : null;
  return Array.isArray(notes) && notes.every(isEviction) ? notes : null;
}

/**
 * Adds `notes`, keeping the newest `HOSTED_LAUNCH_EVICTION_NOTES`. The caller holds the records'
 * lock, so notes never interleave. Notes that do not read are left as they are, so the closing of
 * unused places, which reads them, goes on refusing. A note that cannot be written never fails the
 * launch that caused it.
 */
export async function noteHostedLaunchEvictions(
  recordsPath: string,
  notes: readonly HostedLaunchEviction[],
): Promise<void> {
  if (notes.length === 0) return;
  try {
    const earlier = await hostedLaunchEvictions(recordsPath);
    if (earlier === null) return;
    const evictions = [...earlier, ...notes].slice(-HOSTED_LAUNCH_EVICTION_NOTES);
    await writePrivateJsonFile(hostedLaunchEvictionsPath(recordsPath), {
      schemaVersion: 1,
      evictions,
    });
  } catch {
    // The records are already written; a lost note costs only the trace.
  }
}
