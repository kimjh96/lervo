// The evidence of progress a conversation's loop detection reads (Lervo ADE rooms, "Bounds"): what
// the streak's agents did since it began, from records Lervo did not write for the loop. A message
// that says work happened is no evidence; a commit, a push, a merge, a commitment, or a plan item
// that changed is. What a turn's own calls changed is judged apart, as the turn runs.
import type { ProgressSeen } from "./room-exchange-budget.js";

/** What the check asks: the streak's agents and their sessions here, and since when. */
export interface ProgressQuery {
  readonly repositoryRoot?: string;
  readonly workspaceId: string;
  readonly agents: readonly { readonly agentId: string; readonly sessions: readonly string[] }[];
  readonly sinceMs: number;
  /** The plan items the streak's messages named; only their changes count. */
  readonly planItems: readonly string[];
}

/** What the evidence shows, and the sources that could not be read, which show nothing. */
export interface ProgressFound extends ProgressSeen {
  readonly unread: readonly string[];
}

export type ProgressEvidence = (query: ProgressQuery) => Promise<ProgressFound>;
