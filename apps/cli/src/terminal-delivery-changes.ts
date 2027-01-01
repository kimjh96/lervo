// What hooks that run at once make of one context's state: each adds only its own changes to what the
// others wrote meanwhile (ADR-1167). Pure: the files are `terminal-knowledge-session.ts`.
import { isDeepStrictEqual } from "node:util";

import type {
  CommittedElsewhere,
  TerminalKnowledgeSession,
  UnprovenWrites,
} from "./terminal-knowledge-session-state.js";

/** A state one hook read, and what the hook made of it. */
export interface DeliveryChanges {
  readonly before: TerminalKnowledgeSession;
  readonly after: TerminalKnowledgeSession;
}

/** Alike whatever the order of their fields: one side was often read from the file, the other not. */
const same = (left: unknown, right: unknown) => isDeepStrictEqual(left, right);

/**
 * `current` as a list, with what one hook added to and removed from it: the hook's own order first,
 * then what others added since. What the hook only kept, and another removed meanwhile, stays gone.
 */
function withListChanges(
  current: readonly string[],
  before: readonly string[],
  after: readonly string[],
): string[] {
  return [
    ...after.filter((entry) => !before.includes(entry) || current.includes(entry)),
    ...current.filter((entry) => !before.includes(entry) && !after.includes(entry)),
  ];
}

/** The lists that hooks which run at once each add their own entries to. */
const SHARED_LISTS = [
  "writtenPaths",
  "governingToldPaths",
  "actionsTaken",
  "rulesLeftOut",
] as const;

/** What the session still has to look for, which one hook may settle while another adds to it. */
type AwaitedLook = UnprovenWrites | CommittedElsewhere;

/** `current` with the fields one hook set or took away between `before` and `after`. */
function withFieldChanges<Fields extends object>(
  current: Fields,
  before: Partial<Fields>,
  after: Fields,
): Fields {
  const kept = Object.entries(current).filter(([field]) => !(field in before) || field in after);
  const changed = Object.entries(after).filter(
    ([field, value]) => !same(value, before[field as keyof Fields]),
  );
  return Object.fromEntries([...kept, ...changed]) as Fields;
}

/** Whether both were set by the same call for the same time: `lookedAt` and the like may differ. */
const setAlike = (left: AwaitedLook, right: AwaitedLook | undefined) =>
  left.lastCall === right?.lastCall && left.since === right?.since;

/**
 * What is still to look for after one hook changed `before` to `after`. A hook that settled it
 * looked only for the calls `before` names, so it leaves what a newer call set meanwhile. What two
 * hooks set stands from the earlier time. Where no other hook changed anything, what this one made
 * of it stands whole: its look moved the time forward, so the next one does not look back past it.
 */
function withAwaitedLook<Look extends AwaitedLook>(
  current: Look | undefined,
  before: Look | undefined,
  after: Look | undefined,
): Look | undefined {
  if (same(before, after)) return current;
  if (same(before, current) || current === undefined) return after;
  if (after === undefined) return setAlike(current, before) ? undefined : current;
  const since = current.since < after.since ? current.since : after.since;
  return { ...withFieldChanges(current, before ?? {}, after), since };
}

/** The other checkouts still to look in: each hook adds its own directories (ADR-0936). */
function withElsewhere(
  current: CommittedElsewhere | undefined,
  before: CommittedElsewhere | undefined,
  after: CommittedElsewhere | undefined,
): CommittedElsewhere | undefined {
  const awaited = withAwaitedLook(current, before, after);
  if (awaited === undefined || current === undefined || after === undefined) return awaited;
  const directories = withListChanges(
    current.directories,
    before?.directories ?? [],
    after.directories,
  );
  return directories.length === 0 ? undefined : { ...awaited, directories };
}

/** The fields that say what is still to look for, and what the files found then are checked by. */
function awaitedFields(
  current: TerminalKnowledgeSession,
  { before, after }: DeliveryChanges,
): Pick<TerminalKnowledgeSession, "unprovenWrites" | "committedElsewhere" | "heldBefore"> {
  const unprovenWrites = withAwaitedLook(
    current.unprovenWrites,
    before.unprovenWrites,
    after.unprovenWrites,
  );
  const committedElsewhere = withElsewhere(
    current.committedElsewhere,
    before.committedElsewhere,
    after.committedElsewhere,
  );
  // They cover the same time as `unprovenWrites`, so they stay as long.
  const heldBefore =
    unprovenWrites &&
    (same(before.unprovenWrites, current.unprovenWrites)
      ? after.heldBefore
      : (current.heldBefore ?? after.heldBefore));
  return {
    ...(unprovenWrites === undefined ? {} : { unprovenWrites }),
    ...(committedElsewhere === undefined ? {} : { committedElsewhere }),
    ...(heldBefore === undefined ? {} : { heldBefore }),
  };
}

const AWAITED_FIELDS = ["unprovenWrites", "committedElsewhere", "heldBefore"] as const;
/** The fields `withDeliveryChanges` joins by a rule of their own. */
const JOINED_FIELDS: ReadonlySet<string> = new Set([...SHARED_LISTS, ...AWAITED_FIELDS]);

/**
 * `current` with only what one hook changed between `before` and `after`. The rest of `current` is
 * another hook's, written since `before` was read.
 */
export function withDeliveryChanges(
  current: TerminalKnowledgeSession,
  { before, after }: DeliveryChanges,
): TerminalKnowledgeSession {
  const lists = SHARED_LISTS.map(
    (field) =>
      [
        field,
        withListChanges(current[field] ?? [], before[field] ?? [], after[field] ?? []),
      ] as const,
  );
  const kept = Object.entries(current).filter(
    ([field]) => !JOINED_FIELDS.has(field) && (!(field in before) || field in after),
  );
  const changed = Object.entries(after).filter(
    ([field, value]) =>
      !JOINED_FIELDS.has(field) && !same(value, before[field as keyof TerminalKnowledgeSession]),
  );
  const delivered = Object.entries(current.delivered).filter(
    ([itemId]) => !(itemId in before.delivered) || itemId in after.delivered,
  );
  const given = Object.entries(after.delivered).filter(
    ([itemId, value]) => before.delivered[itemId] !== value,
  );
  return {
    ...(Object.fromEntries([...kept, ...changed]) as unknown as TerminalKnowledgeSession),
    ...Object.fromEntries(lists.filter(([, list]) => list.length > 0)),
    ...awaitedFields(current, { before, after }),
    deniedScopes: withListChanges(current.deniedScopes, before.deniedScopes, after.deniedScopes),
    delivered: Object.fromEntries([...delivered, ...given]),
  };
}
