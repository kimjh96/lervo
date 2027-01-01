import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import {
  MAXIMUM_CAPTURED_AGENT_TURN_BYTES,
  MAXIMUM_CAPTURED_OWNER_TURN_BYTES,
  MAXIMUM_CITED_SECTIONS,
  sha256,
  stableId,
  type InstructionCaptureSurface,
} from "@lervo/repository-knowledge";

import { countLongOwnerTurn } from "./instruction-capture-long-turns.js";
import { MAXIMUM_OWNER_TURNS, recordOwnerTurn } from "./instruction-capture-owner-turn.js";
import {
  CAPTURE_ID,
  validCapture,
  type QueuedInstructionCapture,
} from "./instruction-capture-queue-record.js";
import {
  boundedUtf8Tail,
  holdsSomething,
  INSTRUCTION_CAPTURE_ROOT,
  MAXIMUM_PRIVATE_RECORD_BYTES,
  readPrivate,
  readPrivateGoingOn,
  writePrivate,
} from "./instruction-capture-private-file.js";
import { countUnreadOwnerTurns } from "./instruction-capture-unread-turns.js";

// Stable facade: callers keep importing the capture root, text bound, and agent-turn store here.
export { boundedUtf8Tail, INSTRUCTION_CAPTURE_ROOT } from "./instruction-capture-private-file.js";
export type { QueuedInstructionCapture } from "./instruction-capture-queue-record.js";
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

/**
 * As many as the owner's turns kept for quoting, so a message never leaves the queue unread while
 * its words are still kept (ADR-1006).
 */
export const MAXIMUM_QUEUED_CAPTURES = MAXIMUM_OWNER_TURNS;
export const MAXIMUM_RETAINED_CAPTURES = 32;
export const CAPTURE_RETENTION_MILLISECONDS = 24 * 3_600_000;
const MAXIMUM_RETRY_DELAY_MILLISECONDS = 24 * 3_600_000;

export type InstructionCaptureEnqueueResult =
  | { status: "queued"; captureId: string }
  /** `waitsForRoom`: it was assessed, and only waits until there is room to hold it. */
  | { status: "already_queued"; captureId: string; waitsForRoom?: true }
  /** `turn_too_large` is counted here for the owner (unless retained); no caller counts it again. */
  | { status: "skipped"; reason: "empty_turn" | "turn_too_large" | "retained_queue_full" };

/**
 * Queues one owner turn for semantic assessment. It performs only bounded local file work, so it
 * fits the ADR-0451 hook budget. Past the bound the oldest ordinary record is given up and counted
 * where the owner sees it.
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
  /**
   * ADR-0809: with `retained`, the sections the owner's words point to, with the hash of the text
   * they hold now. The record keeps the path and heading; the hashes make text that changed again
   * a new record, and the same text the same one.
   */
  citedSections?: ReadonlyArray<{ path: string; heading: string; contentHash: string }>;
  /** ADR-0809: with `citedSections`, the rule ID these words restate. */
  restates?: string;
  now: Date;
}): Promise<InstructionCaptureEnqueueResult> {
  if (input.ownerTurn.trim() === "") return { status: "skipped", reason: "empty_turn" };
  const citedSections =
    input.retained === true && input.citedSections !== undefined && input.citedSections.length > 0
      ? input.citedSections.slice(0, MAXIMUM_CITED_SECTIONS)
      : null;
  const restates = citedSections === null ? undefined : input.restates;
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
          ...(input.addressedAgentId == null ? {} : { addressedAgentId: input.addressedAgentId }),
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
    ...(citedSections === null ? {} : { citedSections }),
    ...(restates === undefined ? {} : { restates }),
    // The same words typed in the owner's terminal and in an agent's session are two turns.
    ...(input.addressedAgentId == null ? {} : { addressedAgentId: input.addressedAgentId }),
    ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
  });
  const name = `${captureId}.json`;
  const same = await readPrivate(input.repositoryRoot, INSTRUCTION_CAPTURE_QUEUE_ROOT, name);
  if (validCapture(same))
    return {
      status: "already_queued",
      captureId,
      ...(same.waitsForRoom === undefined ? {} : { waitsForRoom: true }),
    };
  if (
    input.retained === true &&
    (await listQueuedInstructionCaptures(input.repositoryRoot)).filter(
      (capture) => capture.retained === true,
    ).length >= MAXIMUM_RETAINED_CAPTURES
  )
    return { status: "skipped", reason: "retained_queue_full" };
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
    ...(citedSections === null
      ? {}
      : { citedSections: citedSections.map(({ path, heading }) => ({ path, heading })) }),
    ...(restates === undefined ? {} : { restates }),
  };
  await writePrivate(input.repositoryRoot, INSTRUCTION_CAPTURE_QUEUE_ROOT, name, record);
  if (input.retained !== true) await giveUpOverflow(input.repositoryRoot, input.now);
  return { status: "queued", captureId };
}

/**
 * Gives up the oldest ordinary records past the bound. They are counted before they are removed, so
 * a failed count leaves them waiting for the next try. The names alone tell whether there can be
 * too many, so a queue within its bound is not read.
 */
async function giveUpOverflow(repositoryRoot: string, now: Date): Promise<void> {
  if ((await queuedNames(repositoryRoot)).length <= MAXIMUM_QUEUED_CAPTURES) return;
  const ordinary = (await listQueuedInstructionCaptures(repositoryRoot)).filter(
    (capture) => capture.retained !== true,
  );
  const overflow = ordinary.slice(0, Math.max(0, ordinary.length - MAXIMUM_QUEUED_CAPTURES));
  if (overflow.length === 0) return;
  await countUnreadOwnerTurns(repositoryRoot, overflow.length, now);
  for (const { captureId } of overflow)
    await removeQueuedInstructionCapture(repositoryRoot, captureId);
}

async function queuedNames(repositoryRoot: string): Promise<string[]> {
  const directory = resolve(repositoryRoot, INSTRUCTION_CAPTURE_QUEUE_ROOT);
  try {
    return (await readdir(directory)).filter((name) => /^kcap_[a-f0-9]{24}\.json$/u.test(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * The queued records in no order. One that does not read is moved aside whole, so it never stops
 * the others; one whose fields this version does not know stays where it is, with a null capture.
 */
async function* readQueued(
  repositoryRoot: string,
): AsyncGenerator<{ name: string; capture: QueuedInstructionCapture | null }> {
  for (const name of await queuedNames(repositoryRoot)) {
    const value = await readPrivateGoingOn(
      repositoryRoot,
      INSTRUCTION_CAPTURE_QUEUE_ROOT,
      name,
      MAXIMUM_PRIVATE_RECORD_BYTES,
      holdsSomething,
    );
    if (value === null) continue;
    const known = validCapture(value) && `${value.captureId}.json` === name;
    yield { name, capture: known ? value : null };
  }
}

/** Whether a queued capture is one `wanted` takes; reads only until it finds one. */
export async function someQueuedInstructionCapture(
  repositoryRoot: string,
  wanted: (capture: QueuedInstructionCapture) => boolean,
): Promise<boolean> {
  for await (const { capture } of readQueued(repositoryRoot))
    if (capture !== null && wanted(capture)) return true;
  return false;
}

/** The queued captures, oldest first, and the names of the records this version does not know. */
export async function readQueuedInstructionCaptures(
  repositoryRoot: string,
): Promise<{ captures: QueuedInstructionCapture[]; unread: string[] }> {
  const captures: QueuedInstructionCapture[] = [];
  const unread: string[] = [];
  for await (const { name, capture } of readQueued(repositoryRoot))
    if (capture === null) unread.push(name);
    else captures.push(capture);
  captures.sort(
    (left, right) =>
      inOneOrder(left.enqueuedAt, right.enqueuedAt) || inOneOrder(left.captureId, right.captureId),
  );
  return { captures, unread };
}

/** The queued captures, oldest first. */
export async function listQueuedInstructionCaptures(
  repositoryRoot: string,
): Promise<QueuedInstructionCapture[]> {
  return (await readQueuedInstructionCaptures(repositoryRoot)).captures;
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
  const { contentWait: _contentWait, ...read } = capture;
  const next: QueuedInstructionCapture = {
    ...read,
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
  const { contentWait: _contentWait, ...read } = capture;
  const next: QueuedInstructionCapture = {
    ...read,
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

/** A full retention period past the next daily budget reset, whether or not a cycle runs before it. */
export function renewedCaptureExpiry(now: Date): string {
  const nextBudgetDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return new Date(nextBudgetDay + CAPTURE_RETENTION_MILLISECONDS).toISOString();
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
  const expiresAt = renewedCaptureExpiry(now);
  if (capture.retained === true || capture.expiresAt >= expiresAt) return;
  await writePrivate(repositoryRoot, INSTRUCTION_CAPTURE_QUEUE_ROOT, `${capture.captureId}.json`, {
    ...capture,
    expiresAt,
  });
}

/** Removes expired records; reports how many expired unassessed. */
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
  return expired;
}
