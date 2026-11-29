import type { TranscriptActivityStrategy } from "@lervo/adapter-contract";

/**
 * Codex writes each thread to its own rollout file. Lervo knows no other file that a running
 * Codex turn writes, so the rollout file is its only activity.
 */
export const codexTranscriptActivityStrategy: TranscriptActivityStrategy = {
  provider: "codex",
  activityDirectories: () => [],
};
