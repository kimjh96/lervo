import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  MAXIMUM_CAPTURED_AGENT_TURN_BYTES,
  MAXIMUM_CAPTURED_OWNER_TURN_BYTES,
  sha256,
  stableId,
  type InstructionCaptureSurface,
} from "@lervo/repository-knowledge";

import { pruneExpiredAgentTurns } from "./instruction-capture-agent-turn.js";
import { countLongOwnerTurn } from "./instruction-capture-long-turns.js";
import { recordOwnerTurn } from "./instruction-capture-owner-turn.js";
import {
  boundedUtf8Tail,
  INSTRUCTION_CAPTURE_ROOT,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";

// Stable facade: callers keep importing the capture root, text bound, and agent-turn store here.
export { boundedUtf8Tail, INSTRUCTION_CAPTURE_ROOT } from "./instruction-capture-private-file.js";
export {
  readPrecedingAgentTurn,
  recordPrecedingAgentTurn,
} from "./instruction-capture-agent-turn.js";

/**
 * Where an owner turn waits for assessment (ADR-0467), beside the bounded turns intake checks quotes
 * against (`instruction-capture-owner-turn.ts`): a private, Git-ignored, short-lived queue the
 * terminal hook and the conversation runtime write and the knowledge resident drains. Records are
 * 0600 files in 0700 directories, expire after a day, and are deleted as soon as they are
 * assessed. Events never carry this text; they carry `promptDigest` only.
 */
export const INSTRUCTION_CAPTURE_QUEUE_ROOT = `${INSTRUCTION_CAPTURE_ROOT}/queue`;

export const MAXIMUM_QUEUED_CAPTURES = 32;
export const MAXIMUM_RETAINED_CAPTURES = 32;
export const CAPTURE_RETENTION_MILLISECONDS = 24 * 3_600_000;
const MAXIMUM_RETRY_DELAY_MILLISECONDS = 24 * 3_600_000;
const CAPTURE_ID = /^kcap_[a-f0-9]{24}$/u;

export interface QueuedInstructionCapture {
  schemaVersion: 1;
  captureId: string;
  source: InstructionCaptureSurface;
  provider: "codex" | "claude" | null;
  ownerTurn: string;
  precedingAgentTurn: string | null;
  /** sha256 of the owner turn; the only coordinate events may carry. */
  promptDigest: string;
  conversation: { conversationEventId: string; agentId: string | null } | null;
  /**
   * ADR-0693 decision 2: the agent the owner's turn is addressed to, when the turn was typed into
   * a session that runs as that agent, so its preceding turn is that agent's own.
   */
  addressedAgentId?: string;
  /** The number the app gave the owner's words; none for a turn typed in a terminal. */
  messageId?: string;
  /** When the owner sent the numbered words, which may be well before `enqueuedAt`. */
  saidAt?: string;
  enqueuedAt: string;
  expiresAt: string;
  attempts: number;
  /**
   * ADR-0561: an explicitly submitted owner rule whose grounding or fidelity check could not
   * finish. It never expires, is never evicted, and is retried with backoff until it is stored.
   */
  retained?: true;
  /**
   * The retained turn is the owner's own, checked when it was queued. A retained record without it
   * holds whatever an agent submitted before that check, so it waits unassessed.
   */
  ownerVerified?: true;
  /** With `ownerVerified`: the app's numbers of the owner's messages the text came from. */
  messageIds?: string[];
  /** What the agent asked to store, held visibly if the owner's words alone state no rule. */
  proposedRule?: { title: string; statement: string };
  /** Why the rule is not stored, once it is settled and only waits for room to be held. */
  waitsForRoom?: string;
  /** The earliest retry time of a retained record after a failed attempt. */
  nextAttemptAt?: string;
  /**
   * ADR-0561: the independent cross-check rejected this turn's first normalization. The turn
   * regenerates once with these reasons as evidence; a second disagreement holds it as debt.
   */
  crossCheckDisagreement?: { reasonIds: string[] };
}

function validCapture(value: unknown): value is QueuedInstructionCapture {
  const item = value as Partial<QueuedInstructionCapture> | null;
  return (
    item !== null &&
    typeof item === "object" &&
    item.schemaVersion === 1 &&
    typeof item.captureId === "string" &&
    CAPTURE_ID.test(item.captureId) &&
    (item.source === "terminal_prompt" || item.source === "conversation") &&
    typeof item.ownerTurn === "string" &&
    item.ownerTurn.trim() !== "" &&
    Buffer.byteLength(item.ownerTurn) <= MAXIMUM_CAPTURED_OWNER_TURN_BYTES &&
    (item.precedingAgentTurn === null ||
      (typeof item.precedingAgentTurn === "string" &&
        Buffer.byteLength(item.precedingAgentTurn) <= MAXIMUM_CAPTURED_AGENT_TURN_BYTES)) &&
    item.promptDigest === sha256(item.ownerTurn) &&
    typeof item.enqueuedAt === "string" &&
    Number.isFinite(Date.parse(item.enqueuedAt)) &&
    typeof item.expiresAt === "string" &&
    Number.isFinite(Date.parse(item.expiresAt)) &&
    Number.isSafeInteger(item.attempts) &&
    (item.attempts ?? -1) >= 0 &&
    (item.retained === undefined || item.retained === true) &&
    (item.ownerVerified === undefined || item.ownerVerified === true) &&
    (item.saidAt === undefined || typeof item.saidAt === "string") &&
    (item.messageIds === undefined ||
      (Array.isArray(item.messageIds) &&
        item.messageIds.every((id) => typeof id === "string" && /^msg_[a-f0-9]{24}$/u.test(id)))) &&
    (item.proposedRule === undefined ||
      (typeof item.proposedRule === "object" &&
        item.proposedRule !== null &&
        typeof item.proposedRule.title === "string" &&
        typeof item.proposedRule.statement === "string")) &&
    (item.waitsForRoom === undefined || typeof item.waitsForRoom === "string") &&
    (item.addressedAgentId === undefined ||
      (typeof item.addressedAgentId === "string" &&
        /^agt_[a-z0-9]{24}$/u.test(item.addressedAgentId))) &&
    (item.messageId === undefined ||
      (typeof item.messageId === "string" && /^msg_[a-f0-9]{24}$/u.test(item.messageId))) &&
    (item.nextAttemptAt === undefined ||
      (typeof item.nextAttemptAt === "string" &&
        Number.isFinite(Date.parse(item.nextAttemptAt)))) &&
    (item.crossCheckDisagreement === undefined ||
      (typeof item.crossCheckDisagreement === "object" &&
        item.crossCheckDisagreement !== null &&
        Array.isArray(item.crossCheckDisagreement.reasonIds) &&
        item.crossCheckDisagreement.reasonIds.length <= 8 &&
        item.crossCheckDisagreement.reasonIds.every(
          (reason) => typeof reason === "string" && reason.length <= 160,
        )))
  );
}

export type InstructionCaptureEnqueueResult =
  | { status: "queued"; captureId: string }
  /** `waitsForRoom`: it was assessed, and only waits until there is room to hold it. */
  | { status: "already_queued"; captureId: string; waitsForRoom?: true }
  /**
   * `turn_too_large` is already counted where the owner sees it, as unkept or unassessed, unless the
   * turn was a submitted rule; that caller reports it itself. No caller counts it again.
   */
  | { status: "skipped"; reason: "empty_turn" | "turn_too_large" | "retained_queue_full" };

/**
 * Queues one owner turn for semantic assessment. It performs only bounded local file work, so it
 * fits the ADR-0451 hook budget; when the queue is full the oldest record is evicted, because a
 * newer owner turn is the more relevant one.
 */
export async function enqueueInstructionCapture(input: {
  repositoryRoot: string;
  source: InstructionCaptureSurface;
  provider: "codex" | "claude" | null;
  ownerTurn: string;
  precedingAgentTurn: string | null;
  conversation?: { conversationEventId: string; agentId: string | null } | null;
  /** The agent whose own session the owner typed the turn into, if any. */
  addressedAgentId?: string | null;
  messageId?: string;
  /** With `messageId`: when the owner sent it; `now` is when it is queued. */
  saidAt?: Date;
  /** Keep the record until it is settled (ADR-0561 explicit owner rules). */
  retained?: boolean;
  /**
   * With `retained`: the turn is a message the owner sent in the app, found among their kept turns.
   * Without it a retained record waits unassessed and is shown as held.
   */
  ownerVerified?: boolean;
  /** With `ownerVerified`: the app's numbers of the owner's messages `ownerTurn` holds. */
  messageIds?: readonly string[];
  /** With `retained`, the rule the agent asked to store. */
  proposedRule?: { title: string; statement: string };
  now: Date;
}): Promise<InstructionCaptureEnqueueResult> {
  if (input.ownerTurn.trim() === "") return { status: "skipped", reason: "empty_turn" };
  const precedingAgentTurn =
    input.precedingAgentTurn === null || input.precedingAgentTurn.trim() === ""
      ? null
      : boundedUtf8Tail(input.precedingAgentTurn, MAXIMUM_CAPTURED_AGENT_TURN_BYTES);
  // Words the app numbered are the owner's own; an agent that records a rule quotes them, so they
  // are kept even when they are too long for Lervo to assess itself.
  const kept =
    input.messageId !== undefined && input.retained !== true
      ? await recordOwnerTurn(input.repositoryRoot, {
          turn: input.ownerTurn,
          precedingAgentTurn,
          messageId: input.messageId,
          ...(input.saidAt === undefined ? {} : { saidAt: input.saidAt }),
          now: input.now,
        })
      : null;
  const bytes = Buffer.byteLength(input.ownerTurn);
  if (bytes > MAXIMUM_CAPTURED_OWNER_TURN_BYTES) {
    // A submitted rule's caller is told; any other turn is counted, once, where the owner sees it.
    if (input.retained !== true && kept !== "too_long")
      await countLongOwnerTurn(input.repositoryRoot, "unassessed", bytes, input.now);
    return { status: "skipped", reason: "turn_too_large" };
  }
  const promptDigest = sha256(input.ownerTurn);
  const conversation = input.conversation ?? null;
  const captureId = stableId("kcap", {
    source: input.source,
    promptDigest,
    precedingDigest: precedingAgentTurn === null ? null : sha256(precedingAgentTurn),
    conversationEventId: conversation?.conversationEventId ?? null,
    // A submitted rule is its own record: the same words, captured and assessed as an ordinary turn,
    // never stand for it.
    ...(input.retained === true ? { submitted: input.proposedRule ?? null } : {}),
    // The same words typed in the owner's terminal and in an agent's session are two turns.
    ...(input.addressedAgentId == null ? {} : { addressedAgentId: input.addressedAgentId }),
    ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
  });
  const name = `${captureId}.json`;
  const directory = resolve(input.repositoryRoot, INSTRUCTION_CAPTURE_QUEUE_ROOT);
  const same = await readPrivate(resolve(directory, name));
  if (validCapture(same))
    return {
      status: "already_queued",
      captureId,
      ...(same.waitsForRoom === undefined ? {} : { waitsForRoom: true }),
    };
  const all = await listQueuedInstructionCaptures(input.repositoryRoot);
  if (
    input.retained === true &&
    all.filter((capture) => capture.retained === true).length >= MAXIMUM_RETAINED_CAPTURES
  )
    return { status: "skipped", reason: "retained_queue_full" };
  const existing = all.filter((capture) => capture.retained !== true);
  if (input.retained !== true)
    for (const evicted of existing.slice(
      0,
      Math.max(0, existing.length - MAXIMUM_QUEUED_CAPTURES + 1),
    ))
      await removeQueuedInstructionCapture(input.repositoryRoot, evicted.captureId);
  const record: QueuedInstructionCapture = {
    schemaVersion: 1,
    captureId,
    source: input.source,
    provider: input.provider,
    ownerTurn: input.ownerTurn,
    precedingAgentTurn,
    promptDigest,
    conversation,
    ...(input.addressedAgentId == null ? {} : { addressedAgentId: input.addressedAgentId }),
    ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
    ...(input.messageId === undefined || input.saidAt === undefined
      ? {}
      : { saidAt: input.saidAt.toISOString() }),
    enqueuedAt: input.now.toISOString(),
    expiresAt: new Date(input.now.getTime() + CAPTURE_RETENTION_MILLISECONDS).toISOString(),
    attempts: 0,
    ...(input.retained === true ? { retained: true as const } : {}),
    ...(input.retained === true && input.ownerVerified === true
      ? {
          ownerVerified: true as const,
          ...(input.messageIds === undefined || input.messageIds.length === 0
            ? {}
            : { messageIds: [...input.messageIds] }),
        }
      : {}),
    ...(input.retained === true && input.proposedRule !== undefined
      ? { proposedRule: input.proposedRule }
      : {}),
  };
  await writePrivate(input.repositoryRoot, INSTRUCTION_CAPTURE_QUEUE_ROOT, name, record);
  return { status: "queued", captureId };
}

/** Readable queued captures, oldest first; malformed records are skipped, never repaired. */
export async function listQueuedInstructionCaptures(
  repositoryRoot: string,
): Promise<QueuedInstructionCapture[]> {
  const directory = resolve(repositoryRoot, INSTRUCTION_CAPTURE_QUEUE_ROOT);
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => /^kcap_[a-f0-9]{24}\.json$/u.test(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const records: QueuedInstructionCapture[] = [];
  for (const name of names) {
    const value = await readPrivate(resolve(directory, name));
    if (validCapture(value) && `${value.captureId}.json` === name) records.push(value);
  }
  return records.sort(
    (left, right) =>
      left.enqueuedAt.localeCompare(right.enqueuedAt) ||
      left.captureId.localeCompare(right.captureId),
  );
}

export async function removeQueuedInstructionCapture(
  repositoryRoot: string,
  captureId: string,
): Promise<void> {
  if (!CAPTURE_ID.test(captureId)) throw new Error("The capture ID is invalid.");
  await rm(resolve(repositoryRoot, INSTRUCTION_CAPTURE_QUEUE_ROOT, `${captureId}.json`), {
    force: true,
  });
}

/**
 * Records one more failed assessment attempt. The caller drops an ordinary record at its ceiling;
 * a retained record waits an exponentially growing delay, at most a day, before its next attempt.
 */
export async function recordInstructionCaptureAttempt(
  repositoryRoot: string,
  capture: QueuedInstructionCapture,
  now: Date,
): Promise<QueuedInstructionCapture> {
  const attempts = capture.attempts + 1;
  const next: QueuedInstructionCapture = {
    ...capture,
    attempts,
    ...(capture.retained === true
      ? {
          nextAttemptAt: new Date(
            now.getTime() +
              Math.min(MAXIMUM_RETRY_DELAY_MILLISECONDS, 2 ** Math.min(attempts, 16) * 60_000),
          ).toISOString(),
        }
      : {}),
  };
  await writePrivate(
    repositoryRoot,
    INSTRUCTION_CAPTURE_QUEUE_ROOT,
    `${capture.captureId}.json`,
    next,
  );
  return next;
}

/**
 * ADR-0561: records the first cross-check disagreement, so the next cycle regenerates the turn
 * once with the reasons as evidence. It is not a failed attempt and does not consume one.
 */
export async function recordInstructionCaptureDisagreement(
  repositoryRoot: string,
  capture: QueuedInstructionCapture,
  reasonIds: readonly string[],
): Promise<QueuedInstructionCapture> {
  const next: QueuedInstructionCapture = {
    ...capture,
    crossCheckDisagreement: { reasonIds: reasonIds.slice(0, 8).map((id) => id.slice(0, 160)) },
  };
  await writePrivate(
    repositoryRoot,
    INSTRUCTION_CAPTURE_QUEUE_ROOT,
    `${capture.captureId}.json`,
    next,
  );
  return next;
}

/**
 * Keeps a turn a cycle could not assess because its budget was spent until a full retention
 * period past the next daily budget reset, so a budget limit only delays an owner turn and never
 * loses it. The text still rests
 * only in the private queue and is deleted as soon as the turn is assessed.
 */
export async function renewQueuedInstructionCapture(
  repositoryRoot: string,
  capture: QueuedInstructionCapture,
  now: Date,
): Promise<void> {
  // The daily budget resets at the next UTC day, so the turn is kept a full retention period past
  // that reset, whether or not another cycle runs before it.
  const nextBudgetDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const expiresAt = new Date(
    Math.max(now.getTime(), nextBudgetDay) + CAPTURE_RETENTION_MILLISECONDS,
  ).toISOString();
  if (capture.retained === true || capture.expiresAt >= expiresAt) return;
  await writePrivate(repositoryRoot, INSTRUCTION_CAPTURE_QUEUE_ROOT, `${capture.captureId}.json`, {
    ...capture,
    expiresAt,
  });
}

/** Removes expired records and reports how many expired unassessed. */
export async function pruneInstructionCaptureQueue(
  repositoryRoot: string,
  now: Date,
): Promise<number> {
  let expired = 0;
  for (const capture of await listQueuedInstructionCaptures(repositoryRoot)) {
    if (capture.retained === true || Date.parse(capture.expiresAt) > now.getTime()) continue;
    await removeQueuedInstructionCapture(repositoryRoot, capture.captureId);
    expired += 1;
  }
  await pruneExpiredAgentTurns(repositoryRoot, now);
  return expired;
}
