// How long each bounded step of a provider hook may take, in one place (rule_26281f8c). A step past
// its limit is given up so that the hook still answers in time; what it was to tell is then said and
// recorded as unfinished (hook-delivery.ts), never taken as nothing to tell. The whole hook's budget
// is in terminal-hook-budget.ts. Functions take these from outside, so a test chooses its own time.

/** The limits of a hook's steps, in milliseconds. */
export interface TerminalHookLimits {
  /** A tool call's knowledge: the send-backs, the rules it selects, and their check. */
  readonly knowledge: number;
  /** Delivering what judgments of the session's words sent back (ADR-0854). */
  readonly sendBack: number;
  /** Delivering the breaks found in committed text, or looking at them at a turn's end (ADR-0968). */
  readonly writtenSendBack: number;
  /**
   * A turn's first end asking about told breaks (ADR-1020). A session's last turn has no later end
   * to ask at, so a cold process gets the time it needs; with nothing unanswered it spends none.
   */
  readonly writtenAsk: number;
  /**
   * How long after the `Stop` began its reconciliation may still start a step (ADR-0981). Git calls
   * are bounded by the time left, and the turn's repository capture runs after, on its own deadline.
   * It stays below half the hook budget, past which a context server exits.
   */
  readonly stopReconciliation: number;
  /** Checking the names in a turn's messages against its work (pli_e3e1ed02). */
  readonly textHandoff: number;
  /** Checking that a turn named its next steps, from the launch records and the ledger (ADR-0731). */
  readonly nextSteps: number;
  /** Telling an agent that its work changed (ADR-0700). */
  readonly workChange: number;
  /** Recording a text that a duty check trial asks about (ADR-0974). */
  readonly dutyCheck: number;
  /** Waiting for another writer of a delivery's record. */
  readonly recordLock: number;
  /**
   * Waiting for that writer to take back what an answer went out without. Nobody waits for the
   * answer any more, and what is not taken back is never told, so it waits longer.
   */
  readonly takeBackLock: number;
  /** Reading whether the rules of a delivery are still in force; past it, the text says so. */
  readonly ruleStanding: number;
  /** Git placing written breaks where the repository's own files do not say. */
  readonly writtenHeadGit: number;
  /** Git reading written breaks on branches that are not checked out (ADR-1020). */
  readonly writtenBranchGit: number;
  /** Git reading whether a checkout runs its repository's own hooks (ADR-0704). */
  readonly repositoryHooks: number;
  /** The titles of the rules for every reply that end an answer (ADR-0728). */
  readonly everyReplyEnding: number;
  /** Looking for proposals an action touches, at a tool call and at `Stop` alike (ADR-0687). */
  readonly proposals: number;
  /** The freshness check of a commit where no Git hook of Lervo's runs. */
  readonly commitFreshness: number;
  /** Git listing the paths a commit may take, for that check and for the next. */
  readonly commitPaths: number;
  /** Asking for the comparison of a commit's decisions. */
  readonly decisionRequest: number;
  /** Reading that comparison at a push, a merge, or a turn's end. */
  readonly decisionRead: number;
  /** Looking for decisions a push or a merge leaves `proposed` (ADR-0995). */
  readonly decisionStatus: number;
  /** Keeping that look for later when it did not finish. */
  readonly decisionStatusKeep: number;
  /** Each later try of a kept look, at a turn's end or in `lervo knowledge decisions`. */
  readonly decisionStatusLater: number;
  /** Recording a refused push or a refused call; past it, the refusal says it was not recorded. */
  readonly refusalRecord: number;
  /** Recording, once the answer is out, what a hook could not finish telling. */
  readonly missRecord: number;
}

/** What the installed product uses. */
export const TERMINAL_HOOK_LIMITS: TerminalHookLimits = {
  knowledge: 3_000,
  sendBack: 500,
  writtenSendBack: 500,
  writtenAsk: 2_000,
  stopReconciliation: 6_000,
  textHandoff: 3_000,
  nextSteps: 3_000,
  workChange: 500,
  dutyCheck: 300,
  recordLock: 200,
  takeBackLock: 5_000,
  ruleStanding: 200,
  writtenHeadGit: 200,
  writtenBranchGit: 400,
  repositoryHooks: 1_000,
  everyReplyEnding: 1_500,
  proposals: 3_000,
  commitFreshness: 1_500,
  commitPaths: 1_000,
  decisionRequest: 1_000,
  decisionRead: 500,
  decisionStatus: 500,
  decisionStatusKeep: 1_000,
  decisionStatusLater: 5_000,
  refusalRecord: 1_000,
  missRecord: 1_000,
};
