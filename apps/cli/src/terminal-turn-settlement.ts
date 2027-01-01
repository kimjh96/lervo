// Turns that end without a Stop hook (event schema 12; context, reference, and turn evidence,
// "Turns that end without a Stop hook"). Claude runs no Stop hook for an interrupted turn, so a
// hook that finds the same session's open turn still open writes a settlement request here, and a
// detached worker records the turn. Requests are idempotent by the turn's context event, bounded as
// open-turn markers are, and hold the session only as its digest. The worker's lease and drop counts
// live in `terminal-turn-settlement-lease.ts`.
import { constants } from "node:fs";
import { open, opendir, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { terminalIntegrationDirectory } from "./terminal-integration-directory.js";
import {
  validTranscriptPosition,
  type TranscriptPosition,
} from "@lervo/repository-knowledge-runtime";

import { reachedCheckouts } from "./terminal-turn-reached-checkouts.js";
import { sessionOpenTerminalTurn, type OpenTerminalTurn } from "./terminal-open-turns.js";
import { UNTOLD_CHECKOUT_REASONS, type UntoldCheckout } from "./terminal-turn-changes.js";
import {
  isTurnKnowledgeLink,
  markedTurnKnowledgeLink,
  type TurnKnowledgeLink,
} from "./terminal-turn-knowledge-link.js";

const MAXIMUM_REQUESTS = 128;
const MAXIMUM_AGE_MS = 6 * 60 * 60 * 1000;
/** Holds the changed paths of an owed check: about 50,000 of them, beyond a whole branch switch. */
const MAXIMUM_REQUEST_BYTES = 4 * 1024 * 1024;
const EVENT = /^evt_[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u;
const HASH = /^sha256:[a-f0-9]{64}$/u;
const OBSERVATION = /^tobs_[a-f0-9]{32}$/u;
const NAME = /^set_[a-f0-9]{64}\.json$/u;
/** Failed attempts after which a request is dropped and counted instead of retried. */
export const MAXIMUM_SETTLEMENT_ATTEMPTS = 3;

/** How a settled turn ended, as `terminal.turn.observed` names it at schema 12. */
export type TerminalTurnSettlementEnding = "next_prompt" | "session_start";

export interface TerminalTurnSettlementRequest {
  schemaVersion: 1;
  provider: TerminalIntegrationProvider;
  providerSessionDigest: string;
  contextEventId: string;
  ending: TerminalTurnSettlementEnding;
  /** The checkout the settling hook ran in; a linked worktree differs from the repository. */
  executionRoot: string;
  /** The checkout the turn began in, when it is another one: the turn moved. */
  beganInDigest?: string;
  /** The other checkouts the turn reached, each with when it first did; null when unreadable. */
  reached?: readonly { checkout: string; since: string }[] | null;
  /** The prepared snapshot of the prompt that settles the turn; null captures one at settlement. */
  afterObservationId: string | null;
  transcriptStart: TranscriptPosition | null;
  transcriptEnd: TranscriptPosition | null;
  requestedAt: string;
  /** Worker attempts that failed so far. */
  attempts: number;
  /**
   * The governance check the turn still owes (ADR-0862), kept from before the turn is recorded until
   * the check is. A recorded turn whose request has none owes nothing: another settlement or its own
   * Stop recorded it, and a later session start or prompt only asked again.
   */
  owedCheck?: OwedTurnCheck;
  /** Where the turn's knowledge deliveries are (ADR-0898). A request from before it lacks it. */
  knowledgeLink?: TurnKnowledgeLink;
}

/** What a settled turn's check needs that the checkout and its snapshots may no longer hold. */
export interface OwedTurnCheck {
  /** The turn's own changed paths, as it ended. */
  changedPaths: readonly string[];
  /** The checkout they are in, when it is not the request's: the turn moved. */
  checkout?: string;
  /** The turn's checkouts whose changes could not be told. */
  untold?: readonly UntoldCheckout[];
}

/** The event that records a settled turn: one per turn, so two settlements record once. */
export function settledTerminalTurnEventId(contextEventId: string): string {
  return `evt_${sha256(`settled:${contextEventId}`).slice("sha256:".length, "sha256:".length + 32)}`;
}

/** The digest an open-turn marker keeps of the checkout its turn worked in. */
export function terminalExecutionRootDigest(executionRoot: string): string {
  return sha256(resolve(executionRoot));
}

function requestName(contextEventId: string): string {
  return `set_${sha256(contextEventId).slice("sha256:".length)}.json`;
}

function isOwedCheck(value: unknown): value is OwedTurnCheck {
  if (value === null || typeof value !== "object") return false;
  const { changedPaths, checkout, untold } = value as Record<string, unknown>;
  return (
    Array.isArray(changedPaths) &&
    changedPaths.every((path) => typeof path === "string") &&
    (checkout === undefined || isCheckout(checkout)) &&
    (untold === undefined || (Array.isArray(untold) && untold.every(isUntoldCheckout)))
  );
}

function isCheckout(value: unknown): value is string {
  return (
    typeof value === "string" && isAbsolute(value) && value.length <= 4096 && !value.includes("\0")
  );
}

function isUntoldCheckout(value: unknown): value is UntoldCheckout {
  if (value === null || typeof value !== "object") return false;
  const { checkout, reason } = value as Record<string, unknown>;
  return isCheckout(checkout) && UNTOLD_CHECKOUT_REASONS.some((known) => known === reason);
}

function isReachedCheckout(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const { checkout, since } = value as Record<string, unknown>;
  return isCheckout(checkout) && typeof since === "string" && Number.isFinite(Date.parse(since));
}

function isRequest(value: unknown): value is TerminalTurnSettlementRequest {
  if (value === null || typeof value !== "object") return false;
  const item = value as TerminalTurnSettlementRequest;
  const position = (candidate: unknown) => candidate === null || validTranscriptPosition(candidate);
  return (
    item.schemaVersion === 1 &&
    (item.provider === "claude" || item.provider === "codex") &&
    HASH.test(item.providerSessionDigest) &&
    EVENT.test(item.contextEventId) &&
    (item.ending === "next_prompt" || item.ending === "session_start") &&
    isCheckout(item.executionRoot) &&
    (item.beganInDigest === undefined || HASH.test(item.beganInDigest)) &&
    (item.reached === undefined ||
      item.reached === null ||
      (Array.isArray(item.reached) && item.reached.every(isReachedCheckout))) &&
    (item.afterObservationId === null || OBSERVATION.test(item.afterObservationId)) &&
    position(item.transcriptStart) &&
    position(item.transcriptEnd) &&
    Number.isFinite(Date.parse(item.requestedAt)) &&
    Number.isSafeInteger(item.attempts) &&
    item.attempts >= 0 &&
    item.attempts < MAXIMUM_SETTLEMENT_ATTEMPTS &&
    (item.owedCheck === undefined || isOwedCheck(item.owedCheck)) &&
    (item.knowledgeLink === undefined || isTurnKnowledgeLink(item.knowledgeLink))
  );
}

/**
 * The pending requests, oldest first. Expired ones are removed; an unsafe or unreadable directory
 * reads as empty, so a hook never fails on it.
 */
export async function listTerminalTurnSettlements(
  root: string,
  now = new Date(),
): Promise<TerminalTurnSettlementRequest[]> {
  try {
    const directory = await terminalIntegrationDirectory(root, "turn-settlements", false);
    const requests: TerminalTurnSettlementRequest[] = [];
    let count = 0;
    for await (const entry of await opendir(directory)) {
      if (!NAME.test(entry.name) || !entry.isFile()) continue;
      if (++count > MAXIMUM_REQUESTS) break;
      const path = resolve(directory, entry.name);
      const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      let value: unknown;
      try {
        value =
          (await handle.stat()).size > MAXIMUM_REQUEST_BYTES
            ? null
            : JSON.parse(await handle.readFile("utf8"));
      } catch {
        value = null;
      } finally {
        await handle.close();
      }
      if (!isRequest(value) || entry.name !== requestName(value.contextEventId)) {
        await rm(path, { force: true });
        continue;
      }
      if (now.getTime() - Date.parse(value.requestedAt) > MAXIMUM_AGE_MS)
        await rm(path, { force: true });
      else requests.push(value);
    }
    return requests.sort((left, right) => inOneOrder(left.requestedAt, right.requestedAt));
  } catch {
    return [];
  }
}

/** Whether any request waits, without reading them: a hook checks this before launching a worker. */
export async function hasTerminalTurnSettlements(root: string): Promise<boolean> {
  try {
    const directory = await terminalIntegrationDirectory(root, "turn-settlements", false);
    for await (const entry of await opendir(directory)) if (NAME.test(entry.name)) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Writes `request` unless one for the same turn exists or the directory is full. Returns whether a
 * request now waits for the turn.
 */
export async function writeTerminalTurnSettlement(
  root: string,
  request: TerminalTurnSettlementRequest,
): Promise<boolean> {
  if (!isRequest(request)) return false;
  let temporary: string | undefined;
  try {
    const directory = await terminalIntegrationDirectory(root, "turn-settlements", true);
    const target = resolve(directory, requestName(request.contextEventId));
    let count = 0;
    for await (const entry of await opendir(directory)) {
      if (entry.name === requestName(request.contextEventId)) return true;
      if (NAME.test(entry.name)) count += 1;
    }
    if (count >= MAXIMUM_REQUESTS) return false;
    temporary = resolve(directory, `.settlement-${randomUUID()}.tmp`);
    const handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      await handle.writeFile(`${JSON.stringify(request)}\n`);
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
    temporary = undefined;
    return true;
  } catch {
    return false;
  } finally {
    if (temporary !== undefined) await rm(temporary, { force: true }).catch(() => undefined);
  }
}

export async function removeTerminalTurnSettlement(
  root: string,
  contextEventId: string,
): Promise<void> {
  try {
    const directory = await terminalIntegrationDirectory(root, "turn-settlements", false);
    await rm(resolve(directory, requestName(contextEventId)), { force: true });
  } catch {
    /* A request that stays is retried and then expires. */
  }
}

/**
 * Whether the open turn `marker` names began where a hook of `provider` in `executionRoot` runs: the
 * same provider, and the same checkout, or any checkout for a marker from before checkouts were
 * recorded. The caller already matched the session.
 */
export function openTurnSettlesHere(
  marker: OpenTerminalTurn,
  provider: TerminalIntegrationProvider,
  executionRoot: string,
): boolean {
  return (
    marker.provider === provider &&
    (marker.executionRootDigest === undefined ||
      marker.executionRootDigest === terminalExecutionRootDigest(executionRoot))
  );
}

/**
 * Requests the settlement of the same session's turn that is still open, when a new prompt or a
 * session start replaces it. A turn that began in another checkout is asked for with that
 * checkout's digest. Cheap by design: whether the turn was already observed, and which checkout the
 * digest names, are the worker's questions, not the hook's.
 */
export async function requestOpenTerminalTurnSettlement(input: {
  root: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionDigest: string;
  ending: TerminalTurnSettlementEnding;
  afterObservationId: string | null;
  transcriptEnd: TranscriptPosition | null;
  now: Date;
}): Promise<boolean> {
  const marker = await sessionOpenTerminalTurn(input.root, input.providerSessionDigest, input.now);
  if (marker === null || marker.provider !== input.provider) return false;
  const knowledgeLink = markedTurnKnowledgeLink(marker);
  const reached = await reachedCheckouts({
    evidenceRoot: input.root,
    providerSessionDigest: input.providerSessionDigest,
    turnStartedAt: new Date(marker.openedAt),
    until: input.now,
    except: [input.executionRoot],
  }).catch(() => null);
  return writeTerminalTurnSettlement(input.root, {
    schemaVersion: 1,
    provider: input.provider,
    providerSessionDigest: input.providerSessionDigest,
    contextEventId: marker.contextEventId,
    ending: input.ending,
    executionRoot: resolve(input.executionRoot),
    ...(openTurnSettlesHere(marker, input.provider, input.executionRoot)
      ? {}
      : { beganInDigest: marker.executionRootDigest! }),
    ...(reached?.length === 0
      ? {}
      : {
          reached:
            reached?.map(({ root, since }) => ({ checkout: root, since: since.toISOString() })) ??
            null,
        }),
    afterObservationId: input.afterObservationId,
    transcriptStart: marker.transcript ?? null,
    transcriptEnd: input.transcriptEnd,
    requestedAt: input.now.toISOString(),
    attempts: 0,
    ...(knowledgeLink === null ? {} : { knowledgeLink }),
  });
}

/**
 * Replaces the stored request for the same turn, as a failed attempt and an owed check do. Throws
 * when it cannot, and when a later read would refuse what it wrote.
 */
export async function rewriteTerminalTurnSettlement(
  root: string,
  request: TerminalTurnSettlementRequest,
): Promise<void> {
  const content = `${JSON.stringify(request)}\n`;
  if (!isRequest(request) || Buffer.byteLength(content) > MAXIMUM_REQUEST_BYTES)
    throw new Error("The turn settlement request cannot be kept.");
  let temporary: string | undefined;
  try {
    const directory = await terminalIntegrationDirectory(root, "turn-settlements", false);
    temporary = resolve(directory, `.settlement-${randomUUID()}.tmp`);
    const handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      await handle.writeFile(content);
    } finally {
      await handle.close();
    }
    await rename(temporary, resolve(directory, requestName(request.contextEventId)));
    temporary = undefined;
  } finally {
    if (temporary !== undefined) await rm(temporary, { force: true }).catch(() => undefined);
  }
}
