// What one context of a provider session holds of knowledge delivery, and how a write or an emptied
// context changes it (ADR-0687, delivery, "Once per session"). Pure: how its file reads is
// `terminal-stored-knowledge-session.ts`, and the files are `terminal-knowledge-session.ts`.
import {
  EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  isMemoryTextGiven,
  type KnowledgeDeliverySessionState,
} from "@lervo/repository-knowledge";

import { heldUntil, type HeldRules } from "./terminal-held-rules.js";
import type { ActionsTaken } from "./terminal-actions-taken.js";

export interface TerminalKnowledgeSession extends KnowledgeDeliverySessionState, ActionsTaken {
  /**
   * When this session's pre-tool hook first ran. Until then its prompts carry its rules
   * (`knowledgeChangeDelivery: consequential_action_only`); after, its tool calls do.
   */
  preToolHookObservedAt: string | null;
  /**
   * The delivery set this session was first given, which its acknowledgement gate compares from
   * until it acknowledges a version (delivery, "Acknowledgement"). It is not an acknowledgement.
   */
  baseline?: KnowledgeSessionBaseline;
  /**
   * The delivery-set digest whose change this session was last told in full, at a tool call or as
   * the reason an action was held, so a change is told once.
   */
  changeToldDigest?: string;
  /**
   * The kind of gate-marker replay failure this session was last told at a tool call, so a replay
   * that keeps failing the same way is told once; a replay that runs forgets it (pli_376ccf8b).
   */
  replayFailureTold?: string;
  /** Repository-relative paths this turn's tool calls wrote, newest last; emptied at each prompt. */
  writtenPaths?: string[];
  /**
   * What the last turn before this one that wrote left in `writtenPaths` (ADR-1054). It only says
   * whose rules an emptied context gets back; nothing counts it as this turn's writing.
   */
  lastWrittenPaths?: string[];
  /**
   * How often each delivered item went again because its observation did not find it in the
   * transcript, keyed `<item>@<content hash>`, so one that never shows is not sent forever.
   */
  redelivered?: Record<string, number>;
  /**
   * Memory versions a command showed this session in full, by item, such as the texts a lesson was
   * kept beside. With `delivered`, the base of the session's next write on the item (ADR-0726).
   */
  memoryShown?: Record<string, string>;
  /**
   * Memory whose text earlier contexts of this session received, by item, the newest last, so a
   * lesson for a whole folder does not come again with every look inside it (ADR-1074).
   */
  memoryGivenBefore?: Record<string, string>;
  /**
   * The digest of the forms the rules for every reply were last recorded to end this session's
   * tool answers in, so an answer that ends the same way is not recorded again (ADR-0853);
   * forgotten at each prompt and session start.
   */
  everyReplyRecorded?: string;
  /**
   * When the provider's context was last emptied, as `emptiedKnowledgeSession` saw it. Every
   * delivery record names it, so an emptying whose own record was lost is still known (ADR-0853).
   */
  contextStartedAt?: string;
  /**
   * The rules counted as delivered only because this launch's system prompt carries them. The next
   * launch replaces that prompt, so they are held after it only if it carries them too (ADR-0949).
   */
  launchRules?: LaunchHeldRules;
  /**
   * Set while a command that ran may have written files no look at the checkout accounted for yet
   * (ADR-0886); ended by the look that does, or with the turn.
   */
  unprovenWrites?: UnprovenWrites;
  /**
   * Set when a command that ran committed in another directory what no look could name before
   * (ADR-0936); ended by the next call's look there, or with the turn.
   */
  committedElsewhere?: CommittedElsewhere;
  /**
   * What the session held before each time its context was emptied while `unprovenWrites` was set,
   * oldest first, so a file written then is checked against it (ADR-0908); goes with that field.
   */
  heldBefore?: HeldRules[];
  /**
   * Set when the context was emptied after the session wrote: the start, then the next tool call,
   * bring back the rules for what its last turn that wrote did, before its next write (ADR-0908,
   * ADR-1054). It outlives a prompt, which often follows the emptying at once.
   */
  writtenRulesDue?: true;
  /**
   * Files whose canonical documents this context was told, newest last (ADR-1022); forgotten when
   * the context is emptied.
   */
  governingToldPaths?: string[];
  /**
   * Rules a read of this context named only, for space, the first left out first; a later answer
   * brings them whole (ADR-1196). Forgotten when the context is emptied.
   */
  rulesLeftOut?: string[];
  /**
   * How many times a file's documents had no room in the answer to a call on it (ADR-1022). Kept
   * when the context is emptied, since it counts the session and not what the context holds.
   */
  governingLeftOutCount?: number;
}

export interface LaunchHeldRules {
  launchId: string;
  /** Content hashes by rule. */
  rules: Record<string, string>;
}

export interface UnprovenWrites {
  /** When the first such command was about to run; what it wrote was written after it. */
  since: string;
  /** When the last look for them failed. */
  lookedAt?: string;
  /** Set when such a command also commits, so the next call looks whatever rules are awaited. */
  committed?: true;
  /**
   * Set when a look found files on a call that was held, whose reason carries rules only, so the
   * next call looks whatever rules are awaited and brings their lessons (ADR-1074).
   */
  lessonsDue?: true;
}

export interface CommittedElsewhere {
  /** When the first such command was about to run. */
  since: string;
  /** The absolute directories its commits ran in, as the command named them. */
  directories: readonly string[];
}

export interface KnowledgeSessionBaseline {
  deliverySetDigest: string;
  version: number;
}

/** Paths a turn's writes are remembered for; older ones are left out of a change's candidates. */
export const MAXIMUM_WRITTEN_PATHS = 64;
/** Files kept as told about their canonical documents; an older one is told about again. */
export const MAXIMUM_GOVERNING_TOLD_PATHS = 128;
/**
 * Rules kept as left out by a read; past it the oldest wait for a call their scope matches. The
 * longest wait counted on 2026-12-31 was 36.
 */
export const MAXIMUM_RULES_LEFT_OUT = 128;
/** Memory remembered from earlier contexts; an older one comes again as if never given. */
export const MAXIMUM_MEMORY_GIVEN_BEFORE = 128;

export const EMPTY_TERMINAL_KNOWLEDGE_SESSION: TerminalKnowledgeSession = {
  ...EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  preToolHookObservedAt: null,
};

/**
 * The files whose rules an emptied context gets back, newest last; undefined for none. This turn's
 * take the earlier turn's place, but join them while the rules for those are still due, at most
 * `MAXIMUM_WRITTEN_PATHS` together (ADR-1054).
 */
export function filesLastWritten(session: TerminalKnowledgeSession): string[] | undefined {
  const { writtenPaths, lastWrittenPaths } = session;
  if (writtenPaths === undefined || lastWrittenPaths === undefined)
    return writtenPaths ?? lastWrittenPaths;
  if (session.writtenRulesDue !== true) return writtenPaths;
  const stillDue = lastWrittenPaths.filter((path) => !writtenPaths.includes(path));
  return [...stillDue, ...writtenPaths].slice(-MAXIMUM_WRITTEN_PATHS);
}

/** `session` with `paths` this turn wrote, newest last. */
export function withWrittenPaths(
  session: TerminalKnowledgeSession,
  paths: readonly string[],
): TerminalKnowledgeSession {
  if (paths.length === 0) return session;
  const before = (session.writtenPaths ?? []).filter((path) => !paths.includes(path));
  return {
    ...session,
    writtenPaths: [...before, ...new Set(paths)].slice(-MAXIMUM_WRITTEN_PATHS),
  };
}

/** A state one hook read, and what the hook made of it. */
export interface DeliveryChanges {
  readonly before: TerminalKnowledgeSession;
  readonly after: TerminalKnowledgeSession;
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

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
const SHARED_LISTS = ["writtenPaths", "governingToldPaths", "rulesLeftOut"] as const;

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
  const shared = (field: string) => (SHARED_LISTS as readonly string[]).includes(field);
  const kept = Object.entries(current).filter(
    ([field]) => !shared(field) && (!(field in before) || field in after),
  );
  const changed = Object.entries(after).filter(
    ([field, value]) =>
      !shared(field) && !same(value, before[field as keyof TerminalKnowledgeSession]),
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
    deniedScopes: withListChanges(current.deniedScopes, before.deniedScopes, after.deniedScopes),
    delivered: Object.fromEntries([...delivered, ...given]),
  };
}

/** The memory given before the context that ends now, with what that context was given. */
function memoryGivenBefore(session: TerminalKnowledgeSession): Record<string, string> | undefined {
  const given = Object.entries(session.delivered).filter(([itemId, value]) =>
    isMemoryTextGiven(itemId, value),
  );
  if (given.length === 0) return session.memoryGivenBefore;
  const now = new Set(given.map(([itemId]) => itemId));
  const earlier = Object.entries(session.memoryGivenBefore ?? {}).filter(([id]) => !now.has(id));
  return Object.fromEntries([...earlier, ...given].slice(-MAXIMUM_MEMORY_GIVEN_BEFORE));
}

const withoutFailedLook = ({ lookedAt: _failed, ...writes }: UnprovenWrites): UnprovenWrites =>
  writes;

/**
 * The state after the provider emptied its context at `now`: nothing delivered is still held. A
 * session that wrote is likely to write there again, so those rules are due again, and a look that
 * failed before the emptying delays none of them. An earlier turn's files stay beside this turn's
 * only when their rules were still due, so an emptying makes no rule due that was given and replaced.
 */
export function emptiedKnowledgeSession(
  session: TerminalKnowledgeSession,
  now: Date,
): TerminalKnowledgeSession {
  const {
    everyReplyRecorded: _ending,
    launchRules: _launch,
    governingToldPaths: _told,
    rulesLeftOut: _leftOut,
    unprovenWrites,
    lastWrittenPaths,
    ...kept
  } = session;
  const unproven = unprovenWrites !== undefined;
  const replaced = session.writtenPaths !== undefined && session.writtenRulesDue !== true;
  const givenBefore = memoryGivenBefore(session);
  return {
    ...kept,
    ...(lastWrittenPaths === undefined || replaced ? {} : { lastWrittenPaths }),
    ...EMPTY_KNOWLEDGE_DELIVERY_SESSION,
    ...(givenBefore === undefined ? {} : { memoryGivenBefore: givenBefore }),
    ...(unproven
      ? {
          unprovenWrites: withoutFailedLook(unprovenWrites),
          heldBefore: heldUntil(session.heldBefore, session.delivered, now),
        }
      : {}),
    ...(unproven || filesLastWritten(session) !== undefined
      ? { writtenRulesDue: true as const }
      : {}),
    contextStartedAt: now.toISOString(),
  };
}
