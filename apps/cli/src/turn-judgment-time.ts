// How long a `Stop`'s turn judgment may run (ADR-0738, "Budget from the time left"). While the
// `Stop`'s answer waits for it, it ends inside the handler's own limit. Once the answer is out
// nobody waits, so it has the parked limit instead (ADR-0907): the handler's limit protected only
// the answer, and it cut most judgments before their calls ended.
import { TURN_JUDGMENT_PARKED_LIMIT_MS } from "@lervo/repository-knowledge-runtime";

import { TERMINAL_STOP_RUN_LIMIT_MS } from "./terminal-hook-budget.js";

/** Claude Code ends a `Stop` handler at 30 seconds (ADR-0738, "Budget from the time left"). */
const PROVIDER_STOP_LIMIT_MS = 30_000;
/**
 * When the handler is ended: the provider's limit, or sooner for a served `Stop`, whose context
 * server ends its process once the `Stop` runs past its run limit (ADR-0784).
 */
export const TURN_JUDGMENT_HANDLER_LIMIT_MS = Math.min(
  PROVIDER_STOP_LIMIT_MS,
  TERMINAL_STOP_RUN_LIMIT_MS,
);
/** What the judgment keeps for its record, and a waiting hook for its answer, after the calls. */
export const TURN_JUDGMENT_MARGIN_MS = 3_000;
/** Below this much time left, no call is made and the turn is `unchecked` (`budget`). */
export const TURN_JUDGMENT_MINIMUM_MS = 8_000;
/**
 * What a `Stop` waits to read whether the rules its hold may name are still in force (ADR-0955). It
 * comes out of the margin, so the record write after it keeps the rest.
 */
export const RULE_STANDING_WAIT_MS = 1_000;
/**
 * How far back a second `Stop` reads the notes of `Stop`s that recorded nothing. A note newer than
 * the entry it would take means a later turn's first `Stop` came between (ADR-1016).
 */
export const UNRECORDED_NOTE_LOOK_BACK_MS = 30 * 60_000;
/** What stays after the last record write for the hook to answer. */
const AFTER_RECORD_MS = 1_000;

export interface TurnJudgmentTime {
  /** When the hook started, on the `performance.now()` clock. */
  startedAt: number;
  /** Whether the `Stop`'s answer waits for the judgment; false once a served answer is out. */
  answerWaits: boolean;
}

const endsAt = ({ startedAt, answerWaits }: TurnJudgmentTime) =>
  startedAt + (answerWaits ? TURN_JUDGMENT_HANDLER_LIMIT_MS : TURN_JUDGMENT_PARKED_LIMIT_MS);

/** When the judgment's provider calls end, on the `performance.now()` clock. */
export const judgmentDeadline = (time: TurnJudgmentTime): number =>
  endsAt(time) - TURN_JUDGMENT_MARGIN_MS;

/** When the judgment's last record write gives up its lock wait, on the same clock. */
export const judgmentRecordDeadline = (time: TurnJudgmentTime): number =>
  endsAt(time) - AFTER_RECORD_MS;
