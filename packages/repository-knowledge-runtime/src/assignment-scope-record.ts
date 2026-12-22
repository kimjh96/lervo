// ADR-0883: the assignments of one provider session whose scope was judged, kept in the session's
// send-back record so a tool call reads one file. Each is claimed before it is judged and judged
// once, whichever of the line check and a `Stop` reads it first. This module is the list's shape
// and the pure decisions on it; `owner-rule-send-back-store.ts` keeps it.
import type { WrittenAssignment } from "./owner-rule-turn-written-records.js";

/** Why an assignment was not judged. */
export type AssignmentScopeUncheckedReason =
  | "call_failed"
  | "timeout"
  | "response_invalid"
  | "quote_not_found"
  | "owner_words_unreadable"
  | "owner_words_incomplete";

/** `not_confirmed`: the first answer said narrower and the independent check did not. */
export type AssignmentScopeOutcome =
  | { result: "covers" | "unrelated" | "not_confirmed" }
  | { result: "narrower"; quote: string; leftOut: string; saidAt: string }
  | { result: "unchecked"; reason: AssignmentScopeUncheckedReason };

export type AssignmentScopeEntry = {
  itemId: string;
  /** At most {@link ASSIGNMENT_TITLE_CHARACTERS} characters. */
  title: string;
  createdAt: string;
  claimedAt: string;
  /** When a tool call was denied for a narrower one. */
  deliveredAt?: string;
} & ({ result: "pending" } | ({ settledAt: string } & AssignmentScopeOutcome));

/** A session's judged assignments, oldest first, and what the bound let go of. */
export interface AssignmentScopes {
  entries: AssignmentScopeEntry[];
  /** How many went, and when the newest of them was made: none made by then is judged again. */
  dropped: { count: number; through: string | null };
}

export type NarrowerAssignment = Extract<AssignmentScopeEntry, { result: "narrower" }>;

/** Assignments a session keeps, newest last. */
export const MAXIMUM_ASSIGNMENT_SCOPES = 128;
/** The most narrower assignments one denial carries; the rest go with the next call. */
const ASSIGNMENTS_PER_DENIAL = 3;
const ASSIGNMENT_TITLE_CHARACTERS = 240;
/** Past this a claim whose judgment never came back is not one still running. */
export const ASSIGNMENT_SCOPE_CLAIM_MS = 120_000;

const NONE: AssignmentScopes = { entries: [], dropped: { count: 0, through: null } };

const later = (left: string | null, right: string) =>
  left !== null && Date.parse(left) >= Date.parse(right) ? left : right;

/** `scopes` without its oldest `count` entries, which it then says it let go. */
export function withoutOldest(scopes: AssignmentScopes, count: number): AssignmentScopes {
  const gone = scopes.entries.slice(0, Math.max(0, count));
  if (gone.length === 0) return scopes;
  return {
    entries: scopes.entries.slice(gone.length),
    dropped: {
      count: scopes.dropped.count + gone.length,
      through: gone.reduce(
        (through, entry) => later(through, entry.createdAt),
        scopes.dropped.through,
      ),
    },
  };
}

/** An assignment to judge, as the ledger holds it. */
export type AssignmentToJudge = WrittenAssignment & { title: string; doneWhen: string };

/** Claims those of `made` no judgment claimed before. */
export function claimAssignments(
  current: AssignmentScopes | undefined,
  made: readonly AssignmentToJudge[],
  now: Date,
): { scopes: AssignmentScopes; claimed: AssignmentToJudge[] } {
  const scopes = current ?? NONE;
  const known = new Set(scopes.entries.map((entry) => entry.itemId));
  const { through } = scopes.dropped;
  const claimed = made.filter(
    (item) =>
      !known.has(item.itemId) &&
      (through === null || Date.parse(item.createdAt) > Date.parse(through)),
  );
  if (claimed.length === 0) return { scopes, claimed };
  const entries = [
    ...scopes.entries,
    ...claimed.map(({ itemId, title, createdAt }): AssignmentScopeEntry => ({
      itemId,
      title: title.slice(0, ASSIGNMENT_TITLE_CHARACTERS),
      createdAt,
      claimedAt: now.toISOString(),
      result: "pending",
    })),
  ];
  return {
    scopes: withoutOldest({ ...scopes, entries }, entries.length - MAXIMUM_ASSIGNMENT_SCOPES),
    claimed,
  };
}

/** Records the outcome of a claimed assignment; one already settled stays as it is. */
export function settleAssignment(
  scopes: AssignmentScopes,
  itemId: string,
  outcome: AssignmentScopeOutcome,
  now: Date,
): AssignmentScopes {
  return {
    ...scopes,
    entries: scopes.entries.map((entry) => {
      if (entry.itemId !== itemId || entry.result !== "pending") return entry;
      const { result: _pending, ...claimed } = entry;
      return { ...claimed, ...outcome, settledAt: now.toISOString() };
    }),
  };
}

const undelivered = (entry: AssignmentScopeEntry): entry is NarrowerAssignment =>
  entry.result === "narrower" && entry.deliveredAt === undefined;

/** Whether an assignment was found narrower and no call was denied for it yet. */
export const hasNarrowerUndelivered = (scopes: AssignmentScopes | undefined): boolean =>
  scopes?.entries.some(undelivered) === true;

/** The oldest undelivered narrower assignments, one denial's worth, marked delivered at `now`. */
export function takeNarrower(
  scopes: AssignmentScopes,
  now: Date,
): { scopes: AssignmentScopes; taken: NarrowerAssignment[] } {
  const deliveredAt = now.toISOString();
  const taken = scopes.entries
    .filter(undelivered)
    .slice(0, ASSIGNMENTS_PER_DENIAL)
    .map((entry) => ({ ...entry, deliveredAt }));
  const marked = new Map(taken.map((entry) => [entry.itemId, entry]));
  return {
    scopes: {
      ...scopes,
      entries: scopes.entries.map((entry) => marked.get(entry.itemId) ?? entry),
    },
    taken,
  };
}

/** `scopes` with each of `taken` undelivered again where that delivery still stands. */
export function returnNarrower(
  scopes: AssignmentScopes,
  taken: readonly NarrowerAssignment[],
): AssignmentScopes {
  const ours = new Map(taken.map((entry) => [entry.itemId, entry.deliveredAt]));
  return {
    ...scopes,
    entries: scopes.entries.map((entry) => {
      if (entry.deliveredAt === undefined || ours.get(entry.itemId) !== entry.deliveredAt)
        return entry;
      const { deliveredAt: _at, ...again } = entry;
      return again;
    }),
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";

function isEntry(value: unknown): value is AssignmentScopeEntry {
  if (
    !isObject(value) ||
    !isText(value.itemId) ||
    !isText(value.title) ||
    !isText(value.createdAt) ||
    !isText(value.claimedAt) ||
    (value.deliveredAt !== undefined && !isText(value.deliveredAt))
  )
    return false;
  if (value.result === "pending") return true;
  if (!isText(value.settledAt)) return false;
  if (value.result === "unchecked") return isText(value.reason);
  if (value.result === "narrower")
    return isText(value.quote) && isText(value.leftOut) && isText(value.saidAt);
  return ["covers", "unrelated", "not_confirmed"].includes(value.result as string);
}

/** Whether a stored value is the list as this module writes it. */
export const isAssignmentScopes = (value: unknown): value is AssignmentScopes =>
  isObject(value) &&
  Array.isArray(value.entries) &&
  value.entries.every(isEntry) &&
  isObject(value.dropped) &&
  Number.isSafeInteger(value.dropped.count) &&
  (value.dropped.through === null || isText(value.dropped.through));
