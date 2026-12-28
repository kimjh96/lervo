/** Why an agent's memory entry rests, and what each reason says to its agent and the owner. */
import { shortCommit } from "./short-commit.js";

/** Why an entry went to rest; each is evidence, never age (ADR-0726 decision 4). */
export type AgentMemoryDormancy =
  | { reason: "reverted"; revertCommit: string; revertedCommits: string[]; at: string }
  | { reason: "retired"; at: string }
  | { reason: "superseded"; by: string; at: string }
  | { reason: "paths_gone"; paths: string[]; at: string }
  | { reason: "unused"; sessions: number; at: string };

/** What a dormant entry's reason says, for its agent and the owner. */
export function agentMemoryDormancyText(dormant: AgentMemoryDormancy): string {
  switch (dormant.reason) {
    case "reverted":
      return `a revert (${shortCommit(dormant.revertCommit)}) undid the commit it rests on`;
    case "retired":
      return "it was retired";
    case "superseded":
      return `${dormant.by} reversed it`;
    case "paths_gone":
      return `the base branch no longer has ${dormant.paths.join(", ")}`;
    case "unused":
      return `its text reached ${dormant.sessions} sessions and none acknowledged it`;
  }
}
