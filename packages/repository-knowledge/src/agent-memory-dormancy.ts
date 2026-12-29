/** Why an agent's memory entry rests, and what each reason says to its agent and the owner. */
import { shortCommit } from "./short-commit.js";

/** Why an entry went to rest; each is evidence, never age (ADR-0726 decision 4). */
export type AgentMemoryDormancy =
  | { reason: "reverted"; revertCommit: string; revertedCommits: string[]; at: string }
  | { reason: "retired"; at: string }
  | { reason: "superseded"; by: string; at: string }
  | { reason: "paths_gone"; paths: string[]; at: string }
  | { reason: "unused"; sessions: number; at: string }
  /**
   * What it rests on moved, and two separate judgments found it out of date (ADR-1071): `changed`
   * when it states something that is no longer so, `over` when it only reports work that ended.
   */
  | {
      reason: "outdated";
      verdict: "changed" | "over";
      /** The path or work record that shows it, and the words there; empty for a work record. */
      shown: { in: string; quote: string };
      at: string;
    };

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
    case "outdated":
      return dormant.verdict === "changed"
        ? `something it states is no longer so, as ${dormant.shown.in} shows`
        : `it only reports work that ended, as ${dormant.shown.in} shows`;
  }
}
