// The resident's side of a turn that ended before Lervo could check its changes (Lervo ADE
// coordination, "Reconciliation", #819). Once the turn's end is decoded, the resident checks
// again itself, with backoff, and resumes the agent with what it found: the conflicts to handle,
// or that nothing is in the way of its uncommitted work. When the check still cannot run, Lervo's
// last turn says the work waits on Lervo and names its uncommitted files, so finished work never
// sits silently.
import {
  deferredUntilResumed,
  leftTurnUnchecked,
  type TurnReconciliation,
} from "./conversation-turn-reconciliation.js";
import { listedPaths } from "./claim-message.js";
import { UNTIL_RESUMED, WAIT_PATHS, type TurnCheckWait } from "./turn-check-waits.js";

/** When each check runs after the turn's end, or after the check before it. */
export const TURN_CHECK_DELAYS_MS: readonly number[] = [15_000, 45_000, 120_000, 300_000];
/** How often the check runs again while the agent is suspended, until it is resumed. */
export const TURN_CHECK_SUSPENDED_MS = 300_000;

/** What the retries read, check, and deliver; replaced in tests. */
export interface TurnCheckRetryPorts {
  wait(sessionId: string): Promise<TurnCheckWait | null>;
  clear(sessionId: string): Promise<void>;
  /** Keeps the wait until the agent is resumed (`holdTurnCheckWaitUntilResumed`). */
  holdUntilResumed(sessionId: string): Promise<void>;
  /** A check that is not final (`reconcileWaitingSession`). */
  reconcile(sessionId: string): Promise<TurnReconciliation>;
  /** Gives the session's agent a turn from Lervo; false when the room cannot route it. */
  deliver(sessionId: string, message: string): boolean;
  schedule(run: () => void, delayMs: number): () => void;
}

/** The uncommitted paths of a wait, named for the agent. */
function waitingFiles(paths: readonly string[] | null, count: number | null): string {
  if (paths === null || count === null || paths.length === 0)
    return "Lervo could not list them in time either; `git status` in your worktree shows them.";
  const all = count > paths.length ? ` (${count} paths in all)` : "";
  return `They are ${listedPaths(paths)}${all}.`;
}

/** Lervo's word once the check ran: what conflicts, or that the work may go on. */
export function checkedMessage(blockReason: string | null, paths: readonly string[]): string {
  if (blockReason !== null)
    return `Lervo has now checked the changes your last turn left unchecked. ${blockReason}`;
  return (
    `Lervo has now checked the changes your last turn left unchecked: nothing conflicts with ` +
    `other conversations' work, and ${listedPaths(paths)} ${paths.length > 1 ? "are" : "is"} ` +
    `still uncommitted. If that work is finished, commit and land it now; otherwise end your ` +
    `turn saying what it waits on.`
  );
}

/** Lervo's last word when the check still could not run: the work waits on Lervo. */
export function waitingMessage(wait: TurnCheckWait, code: string): string {
  return (
    `Lervo still could not check the changes your last turn left unchecked (${code}), after ` +
    `${TURN_CHECK_DELAYS_MS.length} tries. Your uncommitted work waits on Lervo, not on you. ` +
    `${waitingFiles(wait.uncommittedPaths, wait.uncommittedCount)} Commit the work that is ` +
    `finished, since a commit needs no check, and say in this conversation that the rest waits ` +
    `on Lervo's check.`
  );
}

/**
 * The checks of sessions whose turn ended unchecked. A session's new turn cancels its pending
 * check, because that turn's own `Stop` checks again. Nothing here throws.
 */
export class TurnCheckRetries {
  private readonly pending = new Map<string, () => void>();

  constructor(private readonly ports: TurnCheckRetryPorts) {}

  /**
   * A session's turn ended, or the resident took the session up after it started: when its last
   * turn ended unchecked, the first check is scheduled.
   */
  async ended(sessionId: string): Promise<void> {
    if (this.pending.has(sessionId)) return;
    const wait = await this.ports.wait(sessionId).catch(() => null);
    if (wait !== null && !this.pending.has(sessionId)) this.next(sessionId, 0);
  }

  /** A session's new turn started; its own `Stop` checks again. */
  started(sessionId: string): void {
    this.pending.get(sessionId)?.();
    this.pending.delete(sessionId);
  }

  private next(
    sessionId: string,
    attempt: number,
    delayMs: number = TURN_CHECK_DELAYS_MS[attempt]!,
  ): void {
    const cancel = this.ports.schedule(() => {
      void this.check(sessionId, attempt);
    }, delayMs);
    this.pending.set(sessionId, cancel);
  }

  private async check(sessionId: string, attempt: number): Promise<void> {
    const wait = await this.ports.wait(sessionId).catch(() => null);
    if (wait === null) {
      this.pending.delete(sessionId);
      return;
    }
    const checked = await this.ports.reconcile(sessionId).catch(() => null);
    // A new turn began while the check ran: its own `Stop` answers for it.
    if (!this.pending.has(sessionId)) return;
    const reconciliation = checked?.reconciliation ?? null;
    const deferred = reconciliation?.status === "deferred" ? reconciliation : null;
    if (checked === null || deferred !== null) {
      // A suspended agent cannot be checked until it is resumed, and a turn would only wake it to
      // end deferred again. The wait stays and the check runs again until the suspension lifts, then
      // tells the agent what it finds: a resumed agent has no turn of its own to check with until a
      // record changes (Bora, #1849). Its tries count from the resume.
      if (deferredUntilResumed(deferred)) {
        if (wait.code !== UNTIL_RESUMED)
          await this.ports.holdUntilResumed(sessionId).catch(() => undefined);
        if (this.pending.has(sessionId)) this.next(sessionId, 0, TURN_CHECK_SUSPENDED_MS);
        return;
      }
      if (attempt + 1 < TURN_CHECK_DELAYS_MS.length) {
        this.next(sessionId, attempt + 1);
        return;
      }
      // A deferral whose listing found nothing uncommitted has nothing for the agent: the checks
      // only tried to narrow the lease, so the wait ends without a turn (pli_da176abc).
      if (deferred !== null && !leftTurnUnchecked(deferred)) {
        this.finish(sessionId, null);
        return;
      }
      // The resident's own listing has more time than the turn's, so it may name what the turn's could not.
      const listed = deferred?.uncommittedPaths;
      const named =
        listed === undefined
          ? wait
          : {
              ...wait,
              uncommittedPaths: listed.slice(0, WAIT_PATHS),
              uncommittedCount: listed.length,
            };
      this.finish(sessionId, waitingMessage(named, deferred?.code ?? wait.code));
      return;
    }
    const paths = reconciliation?.status === "reconciled" ? reconciliation.uncommittedPaths : [];
    this.finish(
      sessionId,
      checked.blockReason !== null || paths.length !== 0
        ? checkedMessage(checked.blockReason, paths)
        : null,
    );
  }

  private finish(sessionId: string, message: string | null): void {
    this.pending.delete(sessionId);
    // A turn the room cannot route keeps the wait, so the session's next turn end tries again.
    if (message !== null && !this.ports.deliver(sessionId, message)) return;
    void this.ports.clear(sessionId).catch(() => undefined);
  }
}
