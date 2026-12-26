// The detached `settle-turns` worker records turns that ended without a Stop hook, with nobody
// reading its output. Until pli_47954897 the hook runtime swallowed its failure, so a lease it could
// not take or a store it could not open left the turns unrecorded with no sign why. Each part of a
// run now keeps its latest failure here until that part next succeeds, and the attention report
// shows it as `turn_settlement_failed`.
import { DetachedRunFailures, type DetachedRunFailure } from "@lervo/repository-knowledge-runtime";

/**
 * - `worker`: the run as a whole: its lease, the request list, the store, and the writer schema;
 *   a failure here settled nothing.
 * - `request`: one turn's record; the other requests were still settled, and a later worker tries
 *   the failed one again until its third attempt drops it.
 */
export const TERMINAL_TURN_SETTLEMENT_STEPS = ["worker", "request"] as const;
export type TerminalTurnSettlementStep = (typeof TERMINAL_TURN_SETTLEMENT_STEPS)[number];

export type TerminalTurnSettlementFailure = DetachedRunFailure<TerminalTurnSettlementStep>;

/** One private record per repository, beside the settlement requests' directory. */
export const TERMINAL_TURN_SETTLEMENT_FAILURES =
  ".lervo/state/terminal-integration/turn-settlement-failures.json";

export const terminalTurnSettlementFailures = new DetachedRunFailures(
  TERMINAL_TURN_SETTLEMENT_FAILURES,
  TERMINAL_TURN_SETTLEMENT_STEPS,
);
