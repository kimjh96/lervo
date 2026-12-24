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

/**
 * One subagent's own transcript, `agent-<id>.jsonl`, from the session's path or from that
 * transcript's own; null for an ID that is no plain name.
 */
export function claudeSubagentTranscript(
  transcriptPath: string,
  subagentId: string,
): string | null {
  if (!/^[\w-]+$/u.test(subagentId)) return null;
  const name = `agent-${subagentId}.jsonl`;
  if (basename(transcriptPath) === name) return transcriptPath;
  const directory = subagentDirectory(transcriptPath);
  return directory === null ? null : resolve(directory, name);
}

export const claudeTranscriptActivityStrategy: TranscriptActivityStrategy = {
  provider: "claude",
  activityDirectories(transcriptPath) {
    const directory = subagentDirectory(transcriptPath);
    return directory === null ? [] : [directory];
  },
};
