/**
 * ADR-1179: how long a waiter that finds the slot free gives the waiters ahead: once until it wakes
 * them itself, and once more until it goes past those that did not ask again.
 */
export const ANSWER_MILLISECONDS = 15_000;

/** What a waiter has seen of a free slot that the waiters ahead of it do not take. */
export interface FreeSlotWatch {
  /** Takes what an attempt saw. True once: the slot stayed free, so the waiters ahead are to be woken. */
  saw(slotIsFree: boolean): boolean;
  /**
   * When the waiters ahead were woken, in epoch milliseconds, once their time to answer has passed;
   * null before that. One that did not ask since then is silent.
   */
  silentSince(): number | null;
}

/** The spans are measured on the monotonic clock; only the answer is compared with recorded times. */
export function watchFreeSlot(answerMilliseconds: number): FreeSlotWatch {
  let freeFrom: number | null = null;
  let asked: { at: number; from: number } | null = null;
  return {
    saw: (slotIsFree) => {
      const now = performance.now();
      if (!slotIsFree) {
        freeFrom = null;
        asked = null;
        return false;
      }
      freeFrom ??= now;
      if (asked !== null || now - freeFrom < answerMilliseconds) return false;
      asked = { at: Date.now(), from: now };
      return true;
    },
    silentSince: () =>
      asked !== null && performance.now() - asked.from >= answerMilliseconds ? asked.at : null,
  };
}
