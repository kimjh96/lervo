import type { ProjectStorage } from "@lervo/project-storage";
import {
  resumeKnowledgeConvergenceReplay,
  type KnowledgeConvergenceProjection,
  type KnowledgeConvergenceReplayState,
} from "@lervo/repository-knowledge";

/**
 * ADR-0599: where each repository's convergence replay stopped, for a long-lived resident process.
 * Beyond `maximumRepositories` the one read longest ago is dropped and starts over when read again.
 */
export function convergenceReplayCache(maximumRepositories: number) {
  const replays = new Map<string, KnowledgeConvergenceReplayState>();
  return {
    rows: (
      root: string,
      events: ProjectStorage["events"],
    ): readonly KnowledgeConvergenceProjection[] => {
      const previous = replays.get(root) ?? null;
      // Dropped first, so a read that throws leaves no state behind.
      replays.delete(root);
      const { rows, state } = resumeKnowledgeConvergenceReplay(events, previous);
      if (replays.size >= maximumRepositories) replays.delete(replays.keys().next().value!);
      replays.set(root, state);
      return rows;
    },
  };
}
