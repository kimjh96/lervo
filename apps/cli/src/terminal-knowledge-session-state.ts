// What one context of a provider session holds of knowledge delivery, and how its stored form reads
// (ADR-0687, delivery, "Once per session"). Pure: the files are `terminal-knowledge-session.ts`.
import { isAbsolute } from "node:path";

import {
  EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  isMemoryTextGiven,
  type KnowledgeDeliverySessionState,
} from "@lervo/repository-knowledge";

import { heldUntil, type HeldRules } from "./terminal-held-rules.js";
import { actionsTakenField, type ActionsTaken } from "./terminal-actions-taken.js";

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
  /**
   * The absolute directories, as the command named them, that its commits ran in, or a program
   * whose writes Lervo does not model.
   */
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
/** Memory remembered from earlier contexts; an older one comes again as if never given. */
const MAXIMUM_MEMORY_GIVEN_BEFORE = 128;

/**
 * The delivered set's revision. Before revision 2 an observation that found a delivery missing
 * from the transcript left it in the set, so a rule whose answer never reached the model (a hook
 * past its deadline prints nothing, yet its delivery was already recorded) was never sent again.
 * A set of an earlier revision is read as empty once, so each rule and memory entry goes again.
 */
const DELIVERED_SET_REVISION = 2;
const MAXIMUM_REDELIVERED = 256;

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

function stringRecord(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function memoryShownField(value: unknown): { memoryShown?: Record<string, string> } {
  const shown = stringRecord(value);
  return Object.keys(shown).length === 0 ? {} : { memoryShown: shown };
}

function memoryGivenBeforeField(value: unknown): { memoryGivenBefore?: Record<string, string> } {
  const given = Object.entries(stringRecord(value)).slice(-MAXIMUM_MEMORY_GIVEN_BEFORE);
  return given.length === 0 ? {} : { memoryGivenBefore: Object.fromEntries(given) };
}

function pathList(value: unknown, maximum: number): string[] {
  return Array.isArray(value)
    ? value.filter((path): path is string => typeof path === "string").slice(-maximum)
    : [];
}

function redeliveredField(value: unknown): { redelivered?: Record<string, number> } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const entries = Object.entries(value)
    .filter((entry): entry is [string, number] => Number.isSafeInteger(entry[1]) && entry[1] > 0)
    .slice(-MAXIMUM_REDELIVERED);
  return entries.length === 0 ? {} : { redelivered: Object.fromEntries(entries) };
}

const isTime = (value: unknown): value is string =>
  typeof value === "string" && !Number.isNaN(Date.parse(value));

function unprovenWritesField(value: unknown): { unprovenWrites?: UnprovenWrites } {
  const unproven = value as Partial<UnprovenWrites> | null | undefined;
  if (typeof unproven !== "object" || unproven === null || !isTime(unproven.since)) return {};
  return {
    unprovenWrites: {
      since: unproven.since,
      ...(isTime(unproven.lookedAt) ? { lookedAt: unproven.lookedAt } : {}),
      ...(unproven.committed === true ? { committed: true as const } : {}),
      ...(unproven.lessonsDue === true ? { lessonsDue: true as const } : {}),
    },
  };
}

function committedElsewhereField(value: unknown): { committedElsewhere?: CommittedElsewhere } {
  const committed = value as Partial<CommittedElsewhere> | null | undefined;
  if (typeof committed !== "object" || committed === null || !isTime(committed.since)) return {};
  if (!Array.isArray(committed.directories)) return {};
  const directories = committed.directories.filter(
    (directory: unknown): directory is string =>
      typeof directory === "string" && isAbsolute(directory),
  );
  return directories.length === 0
    ? {}
    : { committedElsewhere: { since: committed.since, directories } };
}

function launchRulesField(value: unknown): { launchRules?: LaunchHeldRules } {
  const launch = value as Partial<LaunchHeldRules> | null | undefined;
  return typeof launch?.launchId === "string"
    ? { launchRules: { launchId: launch.launchId, rules: stringRecord(launch.rules) } }
    : {};
}

function heldBeforeField(value: unknown): { heldBefore?: HeldRules[] } {
  if (!Array.isArray(value)) return {};
  const held = value.flatMap((entry: Partial<HeldRules> | null): HeldRules[] =>
    entry !== null && isTime(entry.until)
      ? [{ until: entry.until, rules: stringRecord(entry.rules) }]
      : [],
  );
  return held.length === 0 ? {} : { heldBefore: held };
}

function enforcementFields(
  parsed: Record<string, unknown>,
): Pick<
  TerminalKnowledgeSession,
  | "baseline"
  | "changeToldDigest"
  | "contextStartedAt"
  | "everyReplyRecorded"
  | "governingLeftOutCount"
  | "governingToldPaths"
  | "heldBefore"
  | "lastWrittenPaths"
  | "launchRules"
  | "replayFailureTold"
  | "unprovenWrites"
  | "committedElsewhere"
  | "writtenPaths"
  | "writtenRulesDue"
> {
  const baseline = parsed.baseline as Partial<KnowledgeSessionBaseline> | null | undefined;
  const writtenPaths = pathList(parsed.writtenPaths, MAXIMUM_WRITTEN_PATHS);
  const lastWrittenPaths = pathList(parsed.lastWrittenPaths, MAXIMUM_WRITTEN_PATHS);
  const governingToldPaths = pathList(parsed.governingToldPaths, MAXIMUM_GOVERNING_TOLD_PATHS);
  return {
    ...(typeof baseline?.deliverySetDigest === "string" && Number.isSafeInteger(baseline.version)
      ? {
          baseline: {
            deliverySetDigest: baseline.deliverySetDigest,
            version: baseline.version as number,
          },
        }
      : {}),
    ...(typeof parsed.changeToldDigest === "string"
      ? { changeToldDigest: parsed.changeToldDigest }
      : {}),
    ...(isTime(parsed.contextStartedAt) ? { contextStartedAt: parsed.contextStartedAt } : {}),
    ...(typeof parsed.everyReplyRecorded === "string"
      ? { everyReplyRecorded: parsed.everyReplyRecorded }
      : {}),
    ...(typeof parsed.replayFailureTold === "string"
      ? { replayFailureTold: parsed.replayFailureTold }
      : {}),
    ...unprovenWritesField(parsed.unprovenWrites),
    ...committedElsewhereField(parsed.committedElsewhere),
    ...heldBeforeField(parsed.heldBefore),
    ...launchRulesField(parsed.launchRules),
    ...(parsed.writtenRulesDue === true ? { writtenRulesDue: true as const } : {}),
    ...(writtenPaths.length > 0 ? { writtenPaths } : {}),
    ...(lastWrittenPaths.length > 0 ? { lastWrittenPaths } : {}),
    ...(governingToldPaths.length > 0 ? { governingToldPaths } : {}),
    ...(Number.isSafeInteger(parsed.governingLeftOutCount) &&
    (parsed.governingLeftOutCount as number) > 0
      ? { governingLeftOutCount: parsed.governingLeftOutCount as number }
      : {}),
  };
}

/** A state as its file keeps it. */
export function storedKnowledgeSession(session: TerminalKnowledgeSession): string {
  return `${JSON.stringify({ ...session, deliveredSetRevision: DELIVERED_SET_REVISION })}\n`;
}

/** The state a file's text holds; throws when the text is no JSON object. */
export function parseKnowledgeSession(text: string): TerminalKnowledgeSession {
  const parsed = JSON.parse(text) as Record<string, unknown>;
  return {
    delivered:
      parsed.deliveredSetRevision === DELIVERED_SET_REVISION ? stringRecord(parsed.delivered) : {},
    deniedScopes: Array.isArray(parsed.deniedScopes)
      ? parsed.deniedScopes.filter((scope): scope is string => typeof scope === "string")
      : [],
    preToolHookObservedAt:
      typeof parsed.preToolHookObservedAt === "string" ? parsed.preToolHookObservedAt : null,
    ...enforcementFields(parsed),
    ...redeliveredField(parsed.redelivered),
    ...memoryShownField(parsed.memoryShown),
    ...actionsTakenField(parsed.actionsTaken),
    ...memoryGivenBeforeField(parsed.memoryGivenBefore),
  };
}
