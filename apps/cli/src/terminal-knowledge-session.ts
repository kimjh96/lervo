// What one provider session has received from knowledge delivery (ADR-0687, delivery, "Once per
// session"): host-private state beside the session epochs, keyed by the session's digest, emptied
// when the provider's context no longer holds it, and pruned so a long-lived host never grows it.
import { lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import { replaceFile } from "@lervo/filesystem-durability";
import {
  EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  sha256,
  type KnowledgeDeliverySessionState,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import { heldUntil, type HeldRules } from "./terminal-held-rules.js";

export interface TerminalKnowledgeSession extends KnowledgeDeliverySessionState {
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
   * Set when the context was emptied in a turn that had written: the next tool call brings the
   * rules for what the turn wrote back, before its next write (ADR-0908). Ends with the turn.
   */
  writtenRulesDue?: true;
}

export interface UnprovenWrites {
  /** When the first such command was about to run; what it wrote was written after it. */
  since: string;
  /** When the last look for them failed. */
  lookedAt?: string;
  /** Set when such a command also commits, so the next call looks whatever rules are awaited. */
  committed?: true;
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

const SEGMENTS = [".lervo", "state", "terminal-integration", "knowledge-delivery"] as const;
/**
 * The delivered set's revision. Before revision 2 an observation that found a delivery missing
 * from the transcript left it in the set, so a rule whose answer never reached the model (a hook
 * past its deadline prints nothing, yet its delivery was already recorded) was never sent again.
 * A set of an earlier revision is read as empty once, so each rule and memory entry goes again.
 */
const DELIVERED_SET_REVISION = 2;
const MAXIMUM_REDELIVERED = 256;
const MAXIMUM_SESSIONS = 256;
const MAXIMUM_BYTES = 64 * 1024;

export const EMPTY_TERMINAL_KNOWLEDGE_SESSION: TerminalKnowledgeSession = {
  ...EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  preToolHookObservedAt: null,
};

const withoutFailedLook = ({ lookedAt: _failed, ...writes }: UnprovenWrites): UnprovenWrites =>
  writes;

/**
 * The state after the provider emptied its context at `now`: nothing delivered is still held. A
 * turn that had written is still writing, so its rules are due again, and a look that failed before
 * the emptying delays none of them.
 */
export function emptiedKnowledgeSession(
  session: TerminalKnowledgeSession,
  now: Date,
): TerminalKnowledgeSession {
  const { everyReplyRecorded: _forgotten, unprovenWrites, ...kept } = session;
  const unproven = unprovenWrites !== undefined;
  return {
    ...kept,
    ...EMPTY_KNOWLEDGE_DELIVERY_SESSION,
    ...(unproven
      ? {
          unprovenWrites: withoutFailedLook(unprovenWrites),
          heldBefore: heldUntil(session.heldBefore, session.delivered, now),
        }
      : {}),
    ...(unproven || session.writtenPaths !== undefined ? { writtenRulesDue: true as const } : {}),
    contextStartedAt: now.toISOString(),
  };
}

/** The 32 hex digits that name one provider session's host-private files. */
export function knowledgeSessionKey(
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
): string {
  return sha256(`${provider}\0${providerSessionId}`).slice("sha256:".length, 39);
}

function sessionFile(
  root: string,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
): string {
  return resolve(root, ...SEGMENTS, `${knowledgeSessionKey(provider, providerSessionId)}.json`);
}

/**
 * The directory of knowledge delivery state, each level owner-only and never a link, as the
 * session epochs are; null when it does not exist and `create` is false.
 */
export async function knowledgeDeliveryStateDirectory(
  root: string,
  create: boolean,
): Promise<string | null> {
  let directory = root;
  for (const segment of SEGMENTS) {
    directory = resolve(directory, segment);
    if (create)
      await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    const stats = await lstat(directory).catch(() => null);
    if (stats === null) return null;
    if (!stats.isDirectory() || stats.isSymbolicLink())
      throw new Error("Unsafe knowledge delivery state directory.");
  }
  return directory;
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
  | "heldBefore"
  | "replayFailureTold"
  | "unprovenWrites"
  | "committedElsewhere"
  | "writtenPaths"
  | "writtenRulesDue"
> {
  const baseline = parsed.baseline as Partial<KnowledgeSessionBaseline> | null | undefined;
  const writtenPaths = Array.isArray(parsed.writtenPaths)
    ? parsed.writtenPaths
        .filter((path): path is string => typeof path === "string")
        .slice(-MAXIMUM_WRITTEN_PATHS)
    : [];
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
    ...(parsed.writtenRulesDue === true ? { writtenRulesDue: true as const } : {}),
    ...(writtenPaths.length > 0 ? { writtenPaths } : {}),
  };
}

/** The session's state; a session never seen, or one whose file is unreadable, received nothing. */
export async function readTerminalKnowledgeSession(
  root: string,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
): Promise<TerminalKnowledgeSession> {
  if ((await knowledgeDeliveryStateDirectory(root, false)) === null)
    return EMPTY_TERMINAL_KNOWLEDGE_SESSION;
  const path = sessionFile(root, provider, providerSessionId);
  const stats = await lstat(path).catch(() => null);
  if (stats === null || !stats.isFile() || stats.size > MAXIMUM_BYTES)
    return EMPTY_TERMINAL_KNOWLEDGE_SESSION;
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    return {
      delivered:
        parsed.deliveredSetRevision === DELIVERED_SET_REVISION
          ? stringRecord(parsed.delivered)
          : {},
      deniedScopes: Array.isArray(parsed.deniedScopes)
        ? parsed.deniedScopes.filter((scope): scope is string => typeof scope === "string")
        : [],
      preToolHookObservedAt:
        typeof parsed.preToolHookObservedAt === "string" ? parsed.preToolHookObservedAt : null,
      ...enforcementFields(parsed),
      ...redeliveredField(parsed.redelivered),
      ...memoryShownField(parsed.memoryShown),
    };
  } catch {
    return EMPTY_TERMINAL_KNOWLEDGE_SESSION;
  }
}

async function prune(directory: string, keep: string): Promise<void> {
  const names = (await readdir(directory)).filter((name) => /^[a-f0-9]{32}\.json$/u.test(name));
  if (names.length <= MAXIMUM_SESSIONS) return;
  const dated = await Promise.all(
    names.map(async (name) => ({
      name,
      modifiedAt: (await lstat(resolve(directory, name)).catch(() => null))?.mtimeMs ?? 0,
    })),
  );
  dated.sort(
    (left, right) =>
      Number(left.name === keep) - Number(right.name === keep) ||
      left.modifiedAt - right.modifiedAt,
  );
  for (const entry of dated.slice(0, dated.length - MAXIMUM_SESSIONS))
    await rm(resolve(directory, entry.name), { force: true });
}

/**
 * Replaces the session's state. Two tool calls the provider runs at once may each write; the last
 * one wins, so at worst a rule is delivered twice, never withheld.
 */
export async function writeTerminalKnowledgeSession(
  root: string,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  session: TerminalKnowledgeSession,
): Promise<void> {
  const directory = (await knowledgeDeliveryStateDirectory(root, true))!;
  const path = sessionFile(root, provider, providerSessionId);
  const stored = { ...session, deliveredSetRevision: DELIVERED_SET_REVISION };
  await replaceFile(path, `${JSON.stringify(stored)}\n`, { mode: 0o600, syncDirectory: false });
  await prune(directory, path.slice(directory.length + 1));
}
