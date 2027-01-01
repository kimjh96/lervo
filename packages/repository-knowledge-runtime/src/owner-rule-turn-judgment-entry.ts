// ADR-0738, "Each violation is recorded per agent and rule": what one turn judgment is. It names
// the entry's fields, whether stored JSON is one, and how time alone settles it: a `pending` entry
// whose handler was ended reads `unchecked` (`hook_ended`), and an `unchecked` one a day old, or one
// whose words no judgment can read again, reads `unjudged`. The host file that keeps the entries is
// `owner-rule-turn-judgments.ts`.
import {
  canonicalJson,
  type OwnerRuleTurnItemKind,
  type OwnerRuleTurnResult,
} from "@lervo/repository-knowledge";

/**
 * How long after its `Stop` started a judgment whose answer is already out may run (ADR-0907).
 * Of 15 turns the handler's limit had cut, the slowest took 76 seconds when given the time.
 */
export const TURN_JUDGMENT_PARKED_LIMIT_MS = 90_000;
/**
 * A `pending` entry older than this was left by a process that ended. It is longer than any
 * judgment runs, so the resident never judges a turn whose own judgment still does.
 */
export const TURN_JUDGMENT_PENDING_MS = TURN_JUDGMENT_PARKED_LIMIT_MS + 30_000;
/** An entry still `unchecked` this long after its turn is never judged. */
export const TURN_JUDGMENT_UNJUDGED_MS = 24 * 60 * 60 * 1000;

export type TurnJudgmentStatus = "pending" | "judged" | "unchecked" | "unjudged";
/**
 * Why a turn was not judged. `budget`: its `Stop` had under 8 seconds left. `hook_ended`: the
 * handler was ended while it judged. `record_unwritable`: the `pending` entry could not be written
 * in time, so no call was made. `call_failed`, `timeout`, `response_invalid`: a call failed, ran
 * out of time, or answered outside its contract. `check_unfinished`: the judgment finished, and
 * the check of a violation it named did not. `transcript_unreadable`, `rules_unreadable`, and
 * `work_unreadable`: what the judgment reads could not be read; the last is the agent's open work
 * records, which a promise in its last message is judged against (ADR-0747).
 * `transcript_read_failed`: the transcript is there and reading it failed in a way that can pass,
 * such as a denied permission or no free descriptor (ADR-0852). `agent_unreadable`: the launch
 * records could not say which agent the session runs, so whose instructions it was given is not
 * known (ADR-0852, section 3).
 */
export type TurnJudgmentUncheckedReason =
  | "budget"
  | "hook_ended"
  | "record_unwritable"
  | "call_failed"
  | "timeout"
  | "response_invalid"
  | "check_unfinished"
  | "transcript_unreadable"
  | "transcript_read_failed"
  | "rules_unreadable"
  | "work_unreadable"
  | "agent_unreadable";

export interface TurnJudgmentViolation {
  ruleId: string;
  kind: OwnerRuleTurnItemKind;
  index: number;
  /** At most 300 characters, from the message or action it names. */
  quote: string;
  /**
   * Where the message or action starts in the transcript, in bytes (ADR-0854): the break's own
   * place, which tells it apart from another break of the same rule in the same words. Absent
   * when the transcript did not hold it yet, as for the last message a provider reported.
   */
  at?: number;
  judgmentDigest: string;
  checkDigest: string;
  /**
   * Why the check confirmed it, in its own words, at most 300 characters (ADR-1198). Absent when
   * the check gives no reason, and on breaks recorded before it was kept.
   */
  why?: string;
}

/**
 * What the second `Stop` found in what a held turn wrote after its first `Stop`. That `Stop` writes
 * it `pending` before its calls, so words it is ended over are still named and judged (ADR-1016).
 */
export interface TurnJudgmentAfterHold {
  status: Exclude<TurnJudgmentStatus, "unjudged">;
  reason?: TurnJudgmentUncheckedReason;
  violations: TurnJudgmentViolation[];
  /**
   * The turn key of a later turn of the session whose first `Stop` held for what this records,
   * or for the entry's own violations no hold had reached: that turn's `afterHold` then says
   * whether they were put right (ADR-0753).
   */
  heldBy?: string;
  /** The rules of these violations that hold named, each once (ADR-0945); absent as on an entry. */
  heldFor?: string[];
  /** The holder's own: what its second `Stop` read, for the resident (ADR-0764). */
  transcript?: { path: string; start: number; end: number };
  /** When that `Stop` ran, which tells its own `pending` mark from another `Stop`'s. */
  at?: string;
  /** On an entry the hold named: the holding turn's key, judged again with it. */
  by?: string;
  /** The resident's unfinished judgments and its judgment calls, as on a turn's entry. */
  residentAttempts?: number;
  residentJudgeCalls?: number;
}

/** Where a judged turn ran: its provider session and its Lervo conversation. */
export interface TurnJudgmentSession {
  id: string;
  conversationId: string | null;
}

export interface TurnJudgmentEntry {
  /** One turn of one session: the digest of its session and the start of its transcript range. */
  turnKey: string;
  /** When the turn first ended. */
  at: string;
  updatedAt: string;
  agentId: string | null;
  sessionDigest: string;
  /**
   * The provider's session ID and the Lervo conversation the session ran in, as the first `Stop`
   * knew them, so a quote names where its turn is after its transcript is gone. Absent on entries
   * written before they were recorded; `conversationId` is null for a session no conversation ran.
   */
  session?: TurnJudgmentSession;
  turnDigest: string;
  /** The provider the agent ran on. */
  provider: string;
  /** The provider and model that judged the turn, once a call was made. */
  judge: { provider: string; model: string | null } | null;
  status: TurnJudgmentStatus;
  reason?: TurnJudgmentUncheckedReason;
  /** `turn` when the transcript gave the whole turn; `last_message` when only that was judged. */
  basis?: "turn" | "last_message";
  rules: { ruleId: string; contentHash: string; result: OwnerRuleTurnResult }[];
  violations: TurnJudgmentViolation[];
  /** Where the turn's words are, so a later judgment reads them again; null when unknown. */
  transcript: { path: string; start: number; end: number } | null;
  /** Judgments the knowledge resident attempted on this unchecked turn and could not finish. */
  residentAttempts?: number;
  /** Judgment calls the knowledge resident made for this turn, including those whose checks were held back. */
  residentJudgeCalls?: number;
  /** The first `Stop` kept the turn open once, for its own or an earlier turn's confirmed violations. */
  held?: true;
  /**
   * An earlier turn's entry: the turn key of the later turn whose first `Stop` held for its
   * violations. Its `afterHold` then says whether that turn put them right; what that turn wrote is
   * counted on that turn's entry, never on this one (ADR-0744).
   */
  heldBy?: string;
  /**
   * The rules of the entry's own violations its hold named, each once, written with `held`
   * (ADR-0945). Empty when the turn was kept open only for an earlier turn's violations. Absent on
   * a held entry written before it was recorded, so which rules held that turn is not known.
   */
  heldFor?: string[];
  afterHold?: TurnJudgmentAfterHold;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const STATUSES = new Set<unknown>(["pending", "judged", "unchecked", "unjudged"]);

export function entryOf(value: unknown): TurnJudgmentEntry | null {
  if (
    !isRecord(value) ||
    typeof value.turnKey !== "string" ||
    !Number.isFinite(Date.parse(String(value.at))) ||
    !Number.isFinite(Date.parse(String(value.updatedAt))) ||
    !STATUSES.has(value.status) ||
    !Array.isArray(value.rules) ||
    !Array.isArray(value.violations) ||
    typeof value.sessionDigest !== "string" ||
    (value.session !== undefined && !isSession(value.session)) ||
    !isHeldFor(value.heldFor) ||
    (isRecord(value.afterHold) && !isHeldFor(value.afterHold.heldFor))
  )
    return null;
  return value as unknown as TurnJudgmentEntry;
}

const isHeldFor = (value: unknown): value is string[] | undefined =>
  value === undefined ||
  (Array.isArray(value) && value.every((ruleId) => typeof ruleId === "string"));

const isSession = (value: unknown): value is TurnJudgmentSession =>
  isRecord(value) &&
  typeof value.id === "string" &&
  (value.conversationId === null || typeof value.conversationId === "string");

const endedByHook = { status: "unchecked", reason: "hook_ended" } as const;

/**
 * Whether `next` may take the place of the `afterHold` an entry holds: none, or the mark the same
 * second `Stop` wrote before its calls. Another `Stop`'s mark or result stays.
 */
export function takesAfterHold(
  latest: TurnJudgmentAfterHold | undefined,
  next: TurnJudgmentAfterHold,
): boolean {
  return (
    latest === undefined ||
    (latest.status === "pending" && next.status !== "pending" && latest.at === next.at)
  );
}

/**
 * What `entry` reads as at `now`: an abandoned `pending` is unchecked, on the entry and on its
 * `afterHold`, and an unchecked turn is
 * unjudged once a day old or when no transcript range names its words (ADR-0745). Such a turn
 * was judged from its last message alone, which is not kept, so no later judgment can read it.
 */
export function settledTurnJudgment(entry: TurnJudgmentEntry, now: Date): TurnJudgmentEntry {
  const abandoned = (at: string) => now.getTime() - Date.parse(at) > TURN_JUDGMENT_PENDING_MS;
  const after = entry.afterHold;
  if (after?.status === "pending" && abandoned(after.at ?? entry.updatedAt))
    entry = { ...entry, afterHold: { ...after, ...endedByHook } };
  if (entry.status === "pending" && abandoned(entry.updatedAt))
    entry = { ...entry, ...endedByHook };
  if (
    entry.status === "unchecked" &&
    (entry.transcript === null || now.getTime() - Date.parse(entry.at) > TURN_JUDGMENT_UNJUDGED_MS)
  )
    return { ...entry, status: "unjudged" };
  return entry;
}

/**
 * What `entry` is under every settlement time alone makes: `settledTurnJudgment` only turns an
 * abandoned `pending`, the entry's or its `afterHold`'s, into `unchecked` (`hook_ended`) and an
 * `unchecked` into `unjudged`, and no writer writes either result itself, so two reads of one entry
 * at different times agree here.
 */
export function unsettled(entry: TurnJudgmentEntry): string {
  const after = entry.afterHold;
  const open = {
    ...entry,
    ...(entry.status === "pending" ? endedByHook : {}),
    ...(after?.status === "pending" ? { afterHold: { ...after, ...endedByHook } } : {}),
  };
  return canonicalJson(open.status === "unjudged" ? { ...open, status: "unchecked" } : open);
}

/** When an `unjudged` turn became so: when it ended if no transcript range names its words, else a day later. */
export function turnJudgmentUnjudgedAt(entry: TurnJudgmentEntry): string {
  return entry.transcript === null
    ? entry.at
    : new Date(Date.parse(entry.at) + TURN_JUDGMENT_UNJUDGED_MS).toISOString();
}
