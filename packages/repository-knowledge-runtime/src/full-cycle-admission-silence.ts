/**
 * ADR-1179: how long a free slot stays with the waiters ahead: once until the waiter behind wakes
 * them, once more for that wake to be answered, and once for each of them that did answer.
 */
export const ANSWER_MILLISECONDS = 15_000;

/** A waiter ahead in the queue, with when it last asked for the slot, in epoch milliseconds. */
export interface WaiterAhead {
  nonce: string;
  heartbeat: number;
}

/** What a waiter has seen of a free slot that the waiters ahead of it do not take. */
export interface FreeSlotWatch {
  /**
   * Whether this waiter may take the slot now, given who is ahead; null while somebody holds it.
   * Asking does not keep a turn, only taking the slot does: one that asks each time and cannot take
   * it would otherwise keep everybody behind it waiting without an end.
   */
  mayTake(ahead: readonly WaiterAhead[] | null): boolean;
  /** True once for a free slot, when the waiters ahead had their time: they are to be woken now. */
  toWake(): boolean;
  /** How long until the answer can change without a signal, at most the time to answer. */
  lookAgainIn(): number;
}

/** The spans are measured on the monotonic clock; only the wake is compared with recorded times. */
export function watchFreeSlot(answerMilliseconds: number): FreeSlotWatch {
  let ahead = new Set<string>();
  let freeFrom: number | null = null;
  let woken: { at: number; from: number } | null = null;
  /** When a waiter ahead last left the queue, as one that takes the slot does. */
  let leftAt = 0;
  let due = 0;
  return {
    mayTake: (rows) => {
      const now = performance.now();
      const before = ahead;
      ahead = new Set(rows?.map((row) => row.nonce));
      if (rows === null) {
        freeFrom = null;
        woken = null;
        return false;
      }
      if (rows.length === 0) return true;
      if ([...before].some((nonce) => !ahead.has(nonce))) leftAt = now;
      freeFrom ??= now;
      if (woken === null) {
        due = freeFrom + answerMilliseconds;
        return false;
      }
      const { at, from } = woken;
      // Each that answered goes past the silent ones itself, in its place: its time comes first.
      const answered = rows.filter((row) => row.heartbeat >= at).length;
      due = Math.max(from + answerMilliseconds, leftAt) + answered * answerMilliseconds;
      return now >= due;
    },
    toWake: () => {
      const now = performance.now();
      if (freeFrom === null || woken !== null || now < due) return false;
      woken = { at: Date.now(), from: now };
      due = now + answerMilliseconds;
      return true;
    },
    lookAgainIn: () => Math.min(answerMilliseconds, Math.max(1, due - performance.now())),
  };
}
