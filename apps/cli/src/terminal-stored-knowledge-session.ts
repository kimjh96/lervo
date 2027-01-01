// How the stored form of a session's knowledge delivery reads and is written (delivery, "Once per
// session"). A field of an unknown shape reads as absent, so an earlier or damaged file loses that
// field and never the session. Pure: the files are `terminal-knowledge-session.ts`.
import { isAbsolute } from "node:path";

import { actionsTakenField } from "./terminal-actions-taken.js";
import type { HeldRules } from "./terminal-held-rules.js";
import {
  MAXIMUM_GOVERNING_TOLD_PATHS,
  MAXIMUM_MEMORY_GIVEN_BEFORE,
  MAXIMUM_RULES_LEFT_OUT,
  MAXIMUM_WRITTEN_PATHS,
  type CommittedElsewhere,
  type KnowledgeSessionBaseline,
  type LaunchHeldRules,
  type TerminalKnowledgeSession,
  type UnprovenWrites,
} from "./terminal-knowledge-session-state.js";

/**
 * The delivered set's revision. Before revision 2 an observation that found a delivery missing
 * from the transcript left it in the set, so a rule whose answer never reached the model (a hook
 * past its deadline prints nothing, yet its delivery was already recorded) was never sent again.
 * A set of an earlier revision is read as empty once, so each rule and memory entry goes again.
 */
const DELIVERED_SET_REVISION = 2;
const MAXIMUM_REDELIVERED = 256;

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

/** The newest texts of a list, at most `maximum`. */
function textList(value: unknown, maximum: number): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string").slice(-maximum)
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

const lastCallField = ({ lastCall }: { lastCall?: unknown }) =>
  typeof lastCall === "string" ? { lastCall } : {};

function unprovenWritesField(value: unknown): { unprovenWrites?: UnprovenWrites } {
  const unproven = value as Partial<UnprovenWrites> | null | undefined;
  if (typeof unproven !== "object" || unproven === null || !isTime(unproven.since)) return {};
  return {
    unprovenWrites: {
      since: unproven.since,
      ...lastCallField(unproven),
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
    : {
        committedElsewhere: { since: committed.since, ...lastCallField(committed), directories },
      };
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
  | "newInstructionsHeardThrough"
  | "newInstructionsToldThrough"
  | "replayFailureTold"
  | "rulesLeftOut"
  | "unprovenWrites"
  | "committedElsewhere"
  | "writtenPaths"
  | "writtenRulesDue"
> {
  const baseline = parsed.baseline as Partial<KnowledgeSessionBaseline> | null | undefined;
  const writtenPaths = textList(parsed.writtenPaths, MAXIMUM_WRITTEN_PATHS);
  const lastWrittenPaths = textList(parsed.lastWrittenPaths, MAXIMUM_WRITTEN_PATHS);
  const governingToldPaths = textList(parsed.governingToldPaths, MAXIMUM_GOVERNING_TOLD_PATHS);
  const rulesLeftOut = textList(parsed.rulesLeftOut, MAXIMUM_RULES_LEFT_OUT);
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
    ...(rulesLeftOut.length > 0 ? { rulesLeftOut } : {}),
    ...(Number.isSafeInteger(parsed.newInstructionsHeardThrough)
      ? { newInstructionsHeardThrough: parsed.newInstructionsHeardThrough as number }
      : {}),
    ...(Number.isSafeInteger(parsed.newInstructionsToldThrough)
      ? { newInstructionsToldThrough: parsed.newInstructionsToldThrough as number }
      : {}),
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
