// The package exports this module alone as `./transcript-activity`, so the knowledge resident
// reads where Claude writes a turn's activity without loading the Agent SDK.
import { basename, dirname, extname, resolve } from "node:path";

import type { TranscriptActivityStrategy } from "@lervo/adapter-contract";

/**
 * Claude writes a session to `<project>/<session>.jsonl`. A subagent the turn delegates to writes
 * its own transcript to `<project>/<session>/subagents/`, and the main transcript stays still for
 * as long as the subagent works.
 */
function subagentDirectory(transcriptPath: string): string | null {
  if (extname(transcriptPath) !== ".jsonl") return null;
  const session = basename(transcriptPath, ".jsonl");
  return session === "" ? null : resolve(dirname(transcriptPath), session, "subagents");
}

/** One subagent's own transcript, `agent-<id>.jsonl`; null for an ID that is no plain name. */
export function claudeSubagentTranscript(
  transcriptPath: string,
  subagentId: string,
): string | null {
  const directory = subagentDirectory(transcriptPath);
  return directory === null || !/^[\w-]+$/u.test(subagentId)
    ? null
    : resolve(directory, `agent-${subagentId}.jsonl`);
}

export const claudeTranscriptActivityStrategy: TranscriptActivityStrategy = {
  provider: "claude",
  activityDirectories(transcriptPath) {
    const directory = subagentDirectory(transcriptPath);
    return directory === null ? [] : [directory];
  },
};
