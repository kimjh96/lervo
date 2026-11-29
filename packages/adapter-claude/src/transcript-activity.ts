// The package exports this module alone as `./transcript-activity`, so the knowledge resident
// reads where Claude writes a turn's activity without loading the Agent SDK.
import { basename, dirname, extname, resolve } from "node:path";

import type { TranscriptActivityStrategy } from "@lervo/adapter-contract";

/**
 * Claude writes a session to `<project>/<session>.jsonl`. A subagent the turn delegates to writes
 * its own transcript to `<project>/<session>/subagents/`, and the main transcript stays still for
 * as long as the subagent works.
 */
export const claudeTranscriptActivityStrategy: TranscriptActivityStrategy = {
  provider: "claude",
  activityDirectories(transcriptPath) {
    if (extname(transcriptPath) !== ".jsonl") return [];
    const session = basename(transcriptPath, ".jsonl");
    return session === "" ? [] : [resolve(dirname(transcriptPath), session, "subagents")];
  },
};
