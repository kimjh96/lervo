// The claim contract between the pre-tool hook and the core's decision (Lervo ADE coordination,
// "The claim contract"): the request a write makes, and the decision with its holder.
import type { HostedBranchTarget, HostedClaimAnswering } from "@lervo/adapter-contract";

/** The conversation a session writes for, and the agent whose lease its claims widen. */
export interface WritingSession {
  readonly workspaceId: string;
  readonly agentId: string;
}

/** A write a conversation's session is about to make. */
export interface WriteClaimRequest<Session extends WritingSession = WritingSession> {
  readonly workspaceId: string;
  readonly agentId: string;
  readonly providerSessionId: string;
  readonly toolUseId: string | null;
  readonly intent: NonNullable<ReturnType<HostedClaimAnswering["writeIntent"]>>;
  /** The conversation as finding the session's conversation returned it. */
  readonly session: Session;
  /** When the hook answers regardless, on the `performance.now()` clock. */
  readonly deadline: number;
  /**
   * Aborted when the hook answered without this decision, so the write went ahead: a claim that
   * has not taken the scheduler lock stops, and records no refusal.
   */
  readonly signal: AbortSignal;
  /** Called as the claim takes the scheduler lock; the hook then lets it finish before exiting. */
  readonly lockTaken: () => void;
}

/** One holder's refusal of some of a request's paths, as the claim log keeps it. */
export interface ClaimRefusalGroup {
  readonly code: string;
  readonly paths: readonly string[];
  /** The holder's paths that overlap `paths`, when they differ from them. */
  readonly heldPaths?: readonly string[];
  readonly holder: { readonly agentId: string; readonly workspaceId: string | null } | null;
}

/**
 * Who holds a refused path or branch: a live lease, another conversation's changed bytes, a sealed
 * change, or another conversation's worktree that has the branch checked out or tracks it.
 */
export interface ClaimHolder {
  readonly agentId: string;
  readonly displayName: string;
  readonly roleName: string;
  /** `unknown` when the agent's record could not be read; a message then mentions nobody. */
  readonly origin: "team" | "lervo" | "unknown";
  readonly workspaceId: string | null;
  readonly conversationTitle: string | null;
  readonly kind: "lease" | "changed" | "sealed_change" | "branch";
  /**
   * For `changed`: the holder's worktree, and the uncommitted change Lervo saw there just before
   * judging, or null when it could not look in time. For `branch`: the worktree that has the
   * branch checked out or tracks it. Absent for other kinds.
   */
  readonly worktree?: string | null;
  readonly seen?: { readonly file: string; readonly change: string } | null;
  /**
   * For `branch`: the Lervo session label of the session that writes in the holder's worktree, so
   * two sessions of one agent stay apart; null when no launch record names one. Absent otherwise.
   */
  readonly session?: string | null;
}

/**
 * A branch a refusal or a deferral names (Lervo ADE coordination, "Branch claims"): the target as
 * the command named it, and the branch Lervo resolved it to, when it did.
 */
export interface ClaimBranch {
  readonly target: HostedBranchTarget;
  readonly remote: string | null;
  /** Null when Lervo could not resolve the target, as for an unresolvable push. */
  readonly name: string | null;
  /**
   * For a deferral, the remote-tracking branch's tip before the call ran, or null when it did not
   * exist; the check afterwards finds the push that replaced exactly this tip.
   */
  readonly trackingBefore?: string | null;
  /** For a deferral, the commit a push sends, or null for a deletion or a detach. */
  readonly sourceCommit?: string | null;
  /** For a deferral, the branch checked out where the command ran, or null on a detached head. */
  readonly currentBranch?: string | null;
}

/**
 * The core's answer to a claim (Lervo ADE coordination, "The claim contract"). A refusal names
 * its code, the repository-relative paths, the holder, and the message the agent receives; a
 * branch's refusal names the branch and no path. An allowed or deferred call may carry a notice
 * for the agent, and a deferred branch claim names the branches Lervo checks afterwards.
 */
export type ClaimDecision =
  | { readonly decision: "allow"; readonly notice?: string }
  | {
      readonly decision: "deny";
      readonly code: string;
      readonly paths: readonly string[];
      /** The holder's paths that overlap `paths`, when they differ from them. */
      readonly heldPaths?: readonly string[];
      readonly holder: ClaimHolder | null;
      readonly message: string;
      /** The other holders' refusals of the same request, which the message does not name. */
      readonly otherRefusals?: readonly ClaimRefusalGroup[];
      readonly branch?: ClaimBranch;
    }
  | {
      readonly decision: "defer";
      readonly code: string;
      /** What to do instead, when the failure said that trying again alone cannot succeed. */
      readonly remedy?: string;
      readonly notice?: string;
      readonly branches?: readonly ClaimBranch[];
    };

/** Claims a write for the session's conversation: the core's claim decision. */
export type WriteClaimer<Session extends WritingSession = WritingSession> = (
  request: WriteClaimRequest<Session>,
) => Promise<ClaimDecision>;

/** The code a deferral carries when Lervo could not decide in time, or failed without one. */
export const CLAIM_DEFERRED = "claim_deferred";

/**
 * The refusal of a write Lervo could not decide in time or failed to decide. Lervo never lets an
 * unchecked write pass as if it were checked: the write is refused, and the agent may retry it.
 */
export const CLAIM_UNVERIFIED = "claim_unverified";
