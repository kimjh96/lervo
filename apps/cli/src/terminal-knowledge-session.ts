// What one provider session has received from knowledge delivery (ADR-0687, delivery, "Once per
// session"): host-private state beside the session epochs, keyed by the session's digest, emptied
// when the provider's context no longer holds it, and pruned so a long-lived host never grows it.
import { lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { replaceFile } from "@lervo/filesystem-durability";
import {
  EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  sha256,
  type KnowledgeDeliverySessionState,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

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
   * Deliveries whose arrival in the model's context is not yet checked, newest last, and where to
   * check: the provider transcript, read from the size it had when the delivery was made.
   */
  observation?: TerminalKnowledgeObservation;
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
}

export interface KnowledgeSessionBaseline {
  deliverySetDigest: string;
  version: number;
}

/** Paths a turn's writes are remembered for; older ones are left out of a change's candidates. */
export const MAXIMUM_WRITTEN_PATHS = 64;

export interface PendingKnowledgeObservation {
  turnDigest: string;
  version: number;
  /** The transcript size when the hook answered; the delivered context is written after it. */
  transcriptOffset: number;
  /** Each loaded rule and the content hash of the text delivered. */
  rules: { ruleId: string; contentHash: string }[];
  /** Each loaded memory entry, its content hash, and whether its subject or text went (ADR-0693). */
  memory?: { itemId: string; contentHash: string; form: "subject" | "text" }[];
}

export interface TerminalKnowledgeObservation {
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  transcriptPath: string;
  pending: PendingKnowledgeObservation[];
}

/** Deliveries waiting to be observed per session; older ones are left unknown. */
export const MAXIMUM_PENDING_OBSERVATIONS = 16;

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

/** The state after the provider emptied its context at `now`: nothing delivered is still held. */
export function emptiedKnowledgeSession(
  session: TerminalKnowledgeSession,
  now: Date,
): TerminalKnowledgeSession {
  const { everyReplyRecorded: _forgotten, ...kept } = session;
  return {
    ...kept,
    ...EMPTY_KNOWLEDGE_DELIVERY_SESSION,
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

function enforcementFields(
  parsed: Record<string, unknown>,
): Pick<
  TerminalKnowledgeSession,
  | "baseline"
  | "changeToldDigest"
  | "contextStartedAt"
  | "everyReplyRecorded"
  | "replayFailureTold"
  | "writtenPaths"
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
    ...(typeof parsed.contextStartedAt === "string" &&
    !Number.isNaN(Date.parse(parsed.contextStartedAt))
      ? { contextStartedAt: parsed.contextStartedAt }
      : {}),
    ...(typeof parsed.everyReplyRecorded === "string"
      ? { everyReplyRecorded: parsed.everyReplyRecorded }
      : {}),
    ...(typeof parsed.replayFailureTold === "string"
      ? { replayFailureTold: parsed.replayFailureTold }
      : {}),
    ...(writtenPaths.length > 0 ? { writtenPaths } : {}),
  };
}

function observationField(value: unknown): { observation?: TerminalKnowledgeObservation } {
  const observation = value as Partial<TerminalKnowledgeObservation> | null;
  if (
    typeof observation !== "object" ||
    observation === null ||
    (observation.provider !== "claude" && observation.provider !== "codex") ||
    typeof observation.providerSessionId !== "string" ||
    typeof observation.transcriptPath !== "string" ||
    !Array.isArray(observation.pending)
  )
    return {};
  const pending = observation.pending.filter(
    (entry): entry is PendingKnowledgeObservation =>
      typeof entry?.turnDigest === "string" &&
      Number.isSafeInteger(entry.version) &&
      Number.isSafeInteger(entry.transcriptOffset) &&
      Array.isArray(entry.rules) &&
      entry.rules.every(
        (rule) => typeof rule?.ruleId === "string" && typeof rule.contentHash === "string",
      ) &&
      (entry.memory === undefined ||
        (Array.isArray(entry.memory) &&
          entry.memory.every(
            (item) =>
              typeof item?.itemId === "string" &&
              typeof item.contentHash === "string" &&
              (item.form === "subject" || item.form === "text"),
          ))),
  );
  return {
    observation: {
      provider: observation.provider,
      providerSessionId: observation.providerSessionId,
      transcriptPath: observation.transcriptPath,
      pending: pending.slice(-MAXIMUM_PENDING_OBSERVATIONS),
    },
  };
}

/** Every session with deliveries still to observe, for the observer that runs after a turn. */
export async function listPendingKnowledgeObservations(
  root: string,
): Promise<TerminalKnowledgeObservation[]> {
  const directory = await knowledgeDeliveryStateDirectory(root, false);
  if (directory === null) return [];
  const found: TerminalKnowledgeObservation[] = [];
  for (const name of await readdir(directory)) {
    if (!/^[a-f0-9]{32}\.json$/u.test(name)) continue;
    const stats = await lstat(resolve(directory, name)).catch(() => null);
    if (stats === null || !stats.isFile() || stats.size > MAXIMUM_BYTES) continue;
    try {
      const { observation } = observationField(
        (JSON.parse(await readFile(resolve(directory, name), "utf8")) as Record<string, unknown>)
          .observation,
      );
      if (observation !== undefined && observation.pending.length > 0) found.push(observation);
    } catch {
      continue;
    }
  }
  return found;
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
      ...observationField(parsed.observation),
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

/** Adds a delivery to observe; one that loaded no rule and no memory has nothing to observe. */
export function withPendingObservation(
  session: TerminalKnowledgeSession,
  input: {
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    transcriptPath: string;
    pending: PendingKnowledgeObservation;
  },
): TerminalKnowledgeSession {
  if (input.pending.rules.length === 0 && (input.pending.memory?.length ?? 0) === 0) return session;
  const earlier =
    session.observation?.transcriptPath === input.transcriptPath ? session.observation.pending : [];
  // The calls of one tool call share its turn digest and transcript position: one delivery.
  const last = earlier.at(-1);
  const merged =
    last !== undefined &&
    last.turnDigest === input.pending.turnDigest &&
    last.transcriptOffset === input.pending.transcriptOffset
      ? [
          ...earlier.slice(0, -1),
          {
            ...last,
            rules: [...last.rules, ...input.pending.rules],
            memory: [...(last.memory ?? []), ...(input.pending.memory ?? [])],
          },
        ]
      : [...earlier, input.pending];
  return {
    ...session,
    observation: {
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      transcriptPath: input.transcriptPath,
      pending: merged.slice(-MAXIMUM_PENDING_OBSERVATIONS),
    },
  };
}
