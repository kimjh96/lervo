// ADR-0855 section 6: the actions behind the day's `knowledge.action.checked` records, per agent.
// A record is one point's check, not an action: the pre-tool hook and the Git hook each check one
// commit or push. This module groups records into checks by check ID and checks into actions, and
// counts, per agent, the actions no check decided in time, why, and what a late check decided.
// It is a pure decision over records a caller read; it reads no store and no clock.
import type { KnowledgeActionCheckFailureCause } from "./knowledge-action-check.js";

/**
 * How long after an action's first check a check at another point still belongs to it. The
 * provider hook checks a call before it runs, and the Git hook checks the commit or push when the
 * call reaches it, which a command such as `pnpm test && git commit` can delay by minutes. A check
 * later than this is counted as another action, so a call that reaches its commit later than this
 * counts twice.
 */
export const ACTION_CHECK_PAIR_WINDOW_MS = 10 * 60 * 1000;

/** One `knowledge.action.checked` record as the report reads it. */
export interface ActionCheckRecord {
  occurredAt: string;
  sessionDigest: string | null;
  checkoutDigest: string;
  action: string;
  enforcementPoint: string;
  outcome: "allowed" | "held" | "failed_open";
  /** Null for a record written below event schema 29, whose cause is unknown. */
  failedOpenCause: KnowledgeActionCheckFailureCause | null;
  lateOutcome: "allowed" | "held" | null;
  checkId: string | null;
}

/** Why no check of an action decided in time; `unknown` for a record from before schema 29. */
export type ActionCheckCause = KnowledgeActionCheckFailureCause | "unknown";

/** What a check that missed its deadline decided later; `unidentified` when its session did not read. */
export type ActionCheckLateOutcome = "allowed" | "held" | "unidentified";

/** One agent's actions of the day. */
export interface OwnerRuleActionCheckRow {
  /** Null when no turn judgment names the session, or the record names none. */
  agentId: string | null;
  actions: number;
  /** Actions a check decided, `allowed` or `held`, before its deadline. */
  decidedInTime: number;
  /**
   * Actions no check decided in time. An assignment claim was refused, and so was an AI session's
   * commit, push, or merge whose check can never finish: ADR-0855, sections 7 and 8, name the
   * causes per point. The others ran unchecked. A CLI without those refusals, such as 0.106.5, let
   * the action go ahead and recorded the same.
   */
  missed: number;
  /** The missed actions by the cause of their first missed check. */
  causes: Partial<Record<ActionCheckCause, number>>;
  /** Missed actions a check finished after its deadline, by what it decided. */
  late: Record<ActionCheckLateOutcome, number>;
  /** Missed actions no check ever finished. */
  neverFinished: number;
  /**
   * Actions with a check recorded both as decided and as `failed_open` under one check ID
   * (ADR-0855: zero). A check recorded without an ID cannot show it, so it is never counted here.
   */
  decidedAndFailedOpen: number;
}

interface Check {
  point: string;
  start: number;
  session: string | null;
  checkout: string;
  action: string;
  decided: boolean;
  missed: boolean;
  cause: ActionCheckCause | null;
  late: ActionCheckLateOutcome | null;
}

interface Action {
  start: number;
  session: string | null;
  checkout: string;
  action: string;
  checks: Check[];
}

const LATE_RANK: Record<ActionCheckLateOutcome, number> = { unidentified: 0, allowed: 1, held: 2 };

/** The later outcome that tells more: a held one over an allowed one over one that did not read. */
function laterOutcome(
  current: ActionCheckLateOutcome | null,
  next: ActionCheckLateOutcome,
): ActionCheckLateOutcome {
  return current === null || LATE_RANK[next] > LATE_RANK[current] ? next : current;
}

/** Adds one record to its check: a decision, a miss and its cause, or a late result. */
function addRecord(check: Check, record: ActionCheckRecord): void {
  check.session ??= record.sessionDigest;
  if (record.outcome !== "failed_open") {
    check.decided = true;
    return;
  }
  if (record.lateOutcome !== null) {
    check.missed = true;
    check.cause ??= "deadline";
    check.late = laterOutcome(check.late, record.lateOutcome);
    return;
  }
  // A late check whose launch records did not read records under the deadline's check ID. Either
  // record can carry the earlier time: a gate records the time it started, and the hook the time it
  // gave up. A check with both ran its action; one with `session_unreadable` alone was refused.
  const causes = [check.cause, record.failedOpenCause];
  if (causes.includes("deadline") && causes.includes("session_unreadable")) {
    check.missed = true;
    check.cause = "deadline";
    check.late = laterOutcome(check.late, "unidentified");
    return;
  }
  check.missed = true;
  check.cause ??= record.failedOpenCause ?? "unknown";
}

/** The checks the records hold: one per point and check ID, and one per record without an ID. */
function checksOf(records: readonly ActionCheckRecord[]): Check[] {
  const sorted = [...records].sort(
    (left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt),
  );
  const byId = new Map<string, Check>();
  const checks: Check[] = [];
  for (const record of sorted) {
    const key = record.checkId === null ? null : `${record.enforcementPoint}\0${record.checkId}`;
    let check = key === null ? undefined : byId.get(key);
    if (check === undefined) {
      check = {
        point: record.enforcementPoint,
        start: Date.parse(record.occurredAt),
        session: null,
        checkout: record.checkoutDigest,
        action: record.action,
        decided: false,
        missed: false,
        cause: null,
        late: null,
      };
      checks.push(check);
      if (key !== null) byId.set(key, check);
    }
    addRecord(check, record);
  }
  return checks.sort((left, right) => left.start - right.start);
}

/**
 * Whether `check` joins `action`: the same checkout and action, a session that does not differ,
 * within the window of the action's first check, and a point the action has not checked yet. A
 * second check at a point already checked is always another action, such as the second of two
 * commits one call makes: one action's records at one point share one check ID.
 */
function joins(action: Action, check: Check): boolean {
  if (action.checkout !== check.checkout || action.action !== check.action) return false;
  if (check.start - action.start > ACTION_CHECK_PAIR_WINDOW_MS) return false;
  if (action.session !== null && check.session !== null && action.session !== check.session)
    return false;
  return action.checks.every((other) => other.point !== check.point);
}

/** The actions the checks belong to: each check joins the newest action it can, or starts one. */
function actionsOf(checks: readonly Check[]): Action[] {
  const actions: Action[] = [];
  for (const check of checks) {
    const newest = actions.findLast(
      (action) => action.checkout === check.checkout && action.action === check.action,
    );
    if (newest !== undefined && joins(newest, check)) {
      newest.checks.push(check);
      newest.session ??= check.session;
      continue;
    }
    actions.push({
      start: check.start,
      session: check.session,
      checkout: check.checkout,
      action: check.action,
      checks: [check],
    });
  }
  return actions;
}

const emptyRow = (agentId: string | null): OwnerRuleActionCheckRow => ({
  agentId,
  actions: 0,
  decidedInTime: 0,
  missed: 0,
  causes: {},
  late: { allowed: 0, held: 0, unidentified: 0 },
  neverFinished: 0,
  decidedAndFailedOpen: 0,
});

/** Counts one action into its agent's row. */
function countAction(row: OwnerRuleActionCheckRow, action: Action): void {
  row.actions += 1;
  if (action.checks.some((check) => check.decided && check.missed)) row.decidedAndFailedOpen += 1;
  if (action.checks.some((check) => check.decided)) {
    row.decidedInTime += 1;
    return;
  }
  row.missed += 1;
  const cause = action.checks.find((check) => check.missed)?.cause ?? "unknown";
  row.causes[cause] = (row.causes[cause] ?? 0) + 1;
  const late = action.checks.reduce<ActionCheckLateOutcome | null>(
    (current, check) => (check.late === null ? current : laterOutcome(current, check.late)),
    null,
  );
  if (late === null) row.neverFinished += 1;
  else row.late[late] += 1;
}

/**
 * The day's actions per agent, from the records of the day and the pair window around it. An
 * action belongs to the day its first check started in. `agentOf` names the agent of a session
 * digest, or null. Rows are ordered by agent ID, the row of no known agent last.
 */
export function ownerRuleActionChecks(input: {
  records: readonly ActionCheckRecord[];
  from: string;
  to: string;
  agentOf: (sessionDigest: string) => string | null;
}): OwnerRuleActionCheckRow[] {
  const from = Date.parse(input.from);
  const to = Date.parse(input.to);
  const rows = new Map<string | null, OwnerRuleActionCheckRow>();
  for (const action of actionsOf(checksOf(input.records))) {
    if (action.start < from || action.start >= to) continue;
    const agentId = action.session === null ? null : input.agentOf(action.session);
    const row = rows.get(agentId) ?? emptyRow(agentId);
    countAction(row, action);
    rows.set(agentId, row);
  }
  return [...rows.values()].sort((left, right) =>
    left.agentId === right.agentId
      ? 0
      : left.agentId === null
        ? 1
        : right.agentId === null || left.agentId < right.agentId
          ? -1
          : 1,
  );
}
