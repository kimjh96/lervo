// The host's journal of provider records Lervo removed after a rotation (ADR-0821): which session
// of which conversation left, when, and why. Identifiers, sizes, and times only, never a word of
// the conversation. It is host-local and owner-only, beside the launch records that name the same
// sessions.
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { writePrivateTextFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-place.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** The lines kept; the oldest leave first. A removal writes two. */
const JOURNAL_LINES = 512;

/** One provider record Lervo removes. */
export interface HostedTranscriptRemoval {
  readonly workspaceId: string;
  /** The agent whose session it was; null for a conversation started without agents. */
  readonly agentId: string | null;
  readonly provider: string;
  /** The session whose record leaves, and the session that continues it. */
  readonly sessionId: string;
  readonly continuedBy: string;
  /** Why it leaves: the session that continues it has run and rested. */
  readonly reason: "continued_session_rested";
  /**
   * The size before it leaves of the record a resume continues; null when only what the provider
   * keeps beside that record was left.
   */
  readonly bytes: number | null;
}

/**
 * Writes down how far a removal got; rejects when it could not. `started` is written before
 * anything is removed, so a `started` line with no later line for its session means the outcome is
 * unknown, never that nothing was removed.
 */
export type NoteTranscriptRemoval = (
  step: "started" | "removed" | "failed",
  removal: HostedTranscriptRemoval,
) => Promise<void>;

/** `hosted-transcript-removals.jsonl`, beside the launch records. */
export function hostedTranscriptRemovalsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "hosted-transcript-removals.jsonl");
}

/**
 * The journal at `path`, one JSON object a line. Each write keeps the newest `JOURNAL_LINES` lines
 * as they are, so a line that does not read never stops a later one.
 */
export function transcriptRemovalJournal(path: string, now: () => Date): NoteTranscriptRemoval {
  return (step, removal) =>
    withPrivateFileLock(path, async () => {
      const line = JSON.stringify({ at: now().toISOString(), step, ...removal });
      const lines = [...(await linesOf(path)), line].slice(-JOURNAL_LINES);
      await writePrivateTextFile(path, `${lines.join("\n")}\n`);
    });
}

async function linesOf(path: string): Promise<string[]> {
  try {
    return (await readFile(path, "utf8")).split("\n").filter((line) => line !== "");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
