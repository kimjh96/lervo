// ADR-1118: a promise sent back for having no work record is asked again when its agent has a record
// it did not have when the promise was judged. The judgment read the records as they were; the call
// is denied minutes later, and the agent may have given the promise its record between the two.
// These are the pure decisions on the session's send-back record; the caller reads the records and
// asks the check.
import { LINE_CHECK_CLAIM_MS } from "./owner-rule-line-check-cursor.js";
import {
  awaitsDelivery,
  type PromiseUnaskedReason,
  type RuleSendBack,
  type RuleSendBackRecord,
  type SentBackPromise,
} from "./owner-rule-send-back-record.js";

/**
 * How often one send-back's promises are asked again. Each check lets one more call run, so an agent
 * brought a record between every two calls would otherwise never be told.
 */
export const PROMISE_CHECKS = 3;

/**
 * How a send-back's promises stand against the records now. `as_judged`: nothing was brought since,
 * or it is no promise, so what was found still holds. `ask`: a record was brought since and no check
 * has read it. `asking`: that check runs. `unknown`: whether a record covers them is not known.
 * Its reason is why a check gave no answer, or one of these: `check_unfinished`, it never came back;
 * `work_unreadable`, whether there is such a record could not be read; `checks_spent`, there is one
 * after the last of {@link PROMISE_CHECKS}; `check_unavailable`, this call can start no check.
 */
export type PromiseStanding =
  | { status: "as_judged" | "ask" | "asking" }
  | {
      status: "unknown";
      reason: PromiseUnaskedReason | "check_unfinished" | "checks_spent" | "check_unavailable";
    };

/** Whether what `item` promises turns on the records brought since: no check has it or ended it. */
export function promiseTurnsOnRecords({ promise }: Pick<RuleSendBack, "promise">): boolean {
  return promise !== undefined && promise.asking === undefined && promise.unasked === undefined;
}

/**
 * `brought`: whether its agent has a record it did not have then; null when that is not known.
 * `canAsk`: whether the caller can start a check, without which nothing may wait for one.
 */
export function promiseStanding(
  item: Pick<RuleSendBack, "promise">,
  { brought, canAsk }: { brought: boolean | null; canAsk: boolean },
  now: Date,
): PromiseStanding {
  const { promise } = item;
  if (promise === undefined) return { status: "as_judged" };
  if (promise.unasked !== undefined) return { status: "unknown", reason: promise.unasked };
  if (promise.asking !== undefined)
    return now.getTime() - Date.parse(promise.asking) < LINE_CHECK_CLAIM_MS
      ? { status: "asking" }
      : { status: "unknown", reason: "check_unfinished" };
  if (brought === null) return { status: "unknown", reason: "work_unreadable" };
  if (!brought) return { status: "as_judged" };
  if ((promise.checks ?? 0) >= PROMISE_CHECKS) return { status: "unknown", reason: "checks_spent" };
  return canAsk ? { status: "ask" } : { status: "unknown", reason: "check_unavailable" };
}

/** What a check with the records brought since came to. */
export type PromiseAskedAgain =
  /** The promises still covered by none, the first of which a call is denied for; empty for none. */
  | { status: "asked"; uncovered: readonly string[]; through: number }
  /** It gave no answer. The promises are then told, saying that this is unknown. */
  | { status: "unasked"; reason: PromiseUnaskedReason };

/**
 * The undelivered send-backs of `due` nothing asks about yet, claimed at `now`, and the record.
 * `due` maps each to the `through` its records were looked at after. One another check settled
 * since that look has a later `through`, so it is not asked again with the records that check read.
 */
export function claimedPromises(
  record: RuleSendBackRecord,
  due: ReadonlyMap<string, number>,
  now: Date,
): { record: RuleSendBackRecord; claimed: (RuleSendBack & { promise: SentBackPromise })[] } {
  const at = now.toISOString();
  const claimed: (RuleSendBack & { promise: SentBackPromise })[] = [];
  const sendBacks = record.sendBacks.map((item) => {
    const { promise } = item;
    if (promise === undefined || due.get(item.id) !== promise.through) return item;
    if (!awaitsDelivery(item)) return item;
    if (!promiseTurnsOnRecords(item)) return item;
    const mine = {
      ...item,
      promise: { ...promise, checks: (promise.checks ?? 0) + 1, asking: at },
    };
    claimed.push(mine);
    return mine;
  });
  return claimed.length === 0
    ? { record, claimed }
    : { record: { ...record, sendBacks, updatedAt: at }, claimed };
}

/** The record with one claimed check's result; as it was when that claim no longer stands. */
export function withPromiseAskedAgain(
  record: RuleSendBackRecord,
  claim: { id: string; asking: string },
  result: PromiseAskedAgain,
  now: Date,
): RuleSendBackRecord {
  const at = now.toISOString();
  let changed = false;
  const sendBacks = record.sendBacks.map((item) => {
    if (item.id !== claim.id || item.promise?.asking !== claim.asking || !awaitsDelivery(item))
      return item;
    changed = true;
    const { asking: _asked, ...promise } = item.promise;
    if (result.status === "unasked")
      return { ...item, promise: { ...promise, unasked: result.reason } };
    const [first, ...rest] = result.uncovered;
    if (first === undefined) return { ...item, promise, coveredAt: at };
    return {
      ...item,
      quote: first,
      promise: { ...promise, quotes: [first, ...rest], through: result.through },
    };
  });
  return changed ? { ...record, sendBacks, updatedAt: at } : record;
}
