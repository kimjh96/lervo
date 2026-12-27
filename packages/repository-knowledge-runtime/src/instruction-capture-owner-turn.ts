// The owner's recent turns, kept so an agent that records an owner rule is checked against what the
// owner said instead of against its own request. Private, Git-ignored, and short-lived, like the
// capture queue beside it; events never carry this text.
import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { listAgents } from "@lervo/agent-workforce";
import {
  MAXIMUM_CAPTURED_AGENT_TURN_BYTES,
  ownerSaid,
  ownerSaidOnlyPart,
  sha256,
} from "@lervo/repository-knowledge";

import { countLongOwnerTurn } from "./instruction-capture-long-turns.js";

import { OwnerTurnsKept } from "./instruction-capture-owner-turns-kept.js";
import {
  boundedUtf8Tail,
  INSTRUCTION_CAPTURE_ROOT,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";

const OWNER_TURN_ROOT = `${INSTRUCTION_CAPTURE_ROOT}/owner-turns`;
export const MAXIMUM_OWNER_TURNS = 256;
export const OWNER_TURN_RETENTION_MILLISECONDS = 7 * 24 * 3_600_000;
/**
 * One kept turn's record, text and all. It is apart from the bound of one assessment request, so a
 * turn too long for Lervo to assess is still kept for an agent to quote.
 */
export const MAXIMUM_OWNER_TURN_RECORD_BYTES = 192 * 1024;
/** The time and digest name the file, so the oldest are found without reading any. */
const NAME = /^(\d{15})-[a-f0-9]{24}\.json$/u;

export interface OwnerTurn {
  turn: string;
  /** The number the app gave the message; absent on a turn kept before numbers were kept. */
  messageId?: string;
  /**
   * ADR-0882: the agent whose conversation the owner wrote in; absent where the session was no
   * agent's, and on a turn kept before agents were kept.
   */
  addressedAgentId?: string;
  /** The end of the agent reply the owner answered, or null. */
  precedingAgentTurn: string | null;
  /** When the owner said it. The file's name has when it was kept, which a late report makes later. */
  recordedAt: string;
}

async function names(root: string): Promise<string[]> {
  try {
    return (await readdir(resolve(root, OWNER_TURN_ROOT))).filter((name) => NAME.test(name)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

const expired = (name: string, now: Date): boolean =>
  now.getTime() - Number(NAME.exec(name)![1]) > OWNER_TURN_RETENTION_MILLISECONDS;

/**
 * Keeps one turn the owner wrote. The newest 256 stay, each at most seven days. A turn whose record
 * would be over the bound is not kept; it is counted with its size, so the owner sees it was lost.
 */
export async function recordOwnerTurn(
  root: string,
  input: {
    turn: string;
    precedingAgentTurn: string | null;
    messageId?: string;
    addressedAgentId?: string;
    /** When the owner sent it, which a late report from the app does not change. */
    saidAt?: Date;
    /** When it is kept; the seven days run from here. */
    now: Date;
  },
): Promise<"kept" | "empty" | "too_long"> {
  if (input.turn.trim() === "") return "empty";
  const record = {
    schemaVersion: 1,
    turn: input.turn,
    ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
    ...(input.addressedAgentId === undefined ? {} : { addressedAgentId: input.addressedAgentId }),
    precedingAgentTurn:
      input.precedingAgentTurn === null
        ? null
        : boundedUtf8Tail(input.precedingAgentTurn, MAXIMUM_CAPTURED_AGENT_TURN_BYTES),
    recordedAt: (input.saidAt ?? input.now).toISOString(),
  };
  if (Buffer.byteLength(`${JSON.stringify(record)}\n`) > MAXIMUM_OWNER_TURN_RECORD_BYTES) {
    await countLongOwnerTurn(root, "unkept", Buffer.byteLength(input.turn), input.now);
    return "too_long";
  }
  const kept = await names(root);
  for (const [index, name] of kept.entries())
    if (index <= kept.length - MAXIMUM_OWNER_TURNS || expired(name, input.now))
      await rm(resolve(root, OWNER_TURN_ROOT, name), { force: true });
  const digest = sha256(input.turn).slice("sha256:".length, "sha256:".length + 24);
  const time = String(input.now.getTime()).padStart(15, "0");
  await writePrivate(
    root,
    OWNER_TURN_ROOT,
    `${time}-${digest}.json`,
    record,
    MAXIMUM_OWNER_TURN_RECORD_BYTES,
  );
  return "kept";
}

const readOwnerTurn = async (root: string, name: string) =>
  ownerTurn(await readPrivate(root, OWNER_TURN_ROOT, name, MAXIMUM_OWNER_TURN_RECORD_BYTES));

function ownerTurn(value: unknown): OwnerTurn | null {
  const record = value as Partial<OwnerTurn> | null;
  return record !== null &&
    typeof record === "object" &&
    typeof record.turn === "string" &&
    typeof record.recordedAt === "string" &&
    !Number.isNaN(Date.parse(record.recordedAt)) &&
    (record.messageId === undefined || typeof record.messageId === "string") &&
    (record.addressedAgentId === undefined || typeof record.addressedAgentId === "string") &&
    (record.precedingAgentTurn === null || typeof record.precedingAgentTurn === "string")
    ? (record as OwnerTurn)
    : null;
}

/**
 * The names of the project's team agents, which a message the owner starts with `@Name` is
 * addressed to. Lervo's own agents are not the owner's addressees; an unreadable registry gives none.
 */
export async function teamAgentNames(root: string): Promise<string[]> {
  const agents = await listAgents(root, { readOnly: true }).catch(() => []);
  return agents.filter((agent) => agent.origin !== "lervo").map((agent) => agent.displayName);
}

/**
 * The owner's turns that say every quote, as whole sentences or a whole turn, oldest first; `null`
 * when the owner said one of them in no kept turn. The newest turn with a quote answers it. The
 * team agents' @names a turn starts with do not count.
 */
export async function findOwnerTurns(
  root: string,
  quotes: readonly string[],
  now: Date,
): Promise<OwnerTurn[] | null> {
  const wanted = new Set(quotes);
  if (wanted.size === 0) return null;
  const addressees = await teamAgentNames(root);
  const found: OwnerTurn[] = [];
  for (const name of (await names(root)).reverse()) {
    if (expired(name, now)) break;
    const turn = await readOwnerTurn(root, name);
    if (turn === null) continue;
    const here = [...wanted].filter((quote) => ownerSaid(turn.turn, quote, addressees));
    if (here.length === 0) continue;
    for (const quote of here) wanted.delete(quote);
    found.unshift(turn);
    if (wanted.size === 0) return found;
  }
  return null;
}

export type OwnerQuoteRefusal = "owner_words_partial" | "owner_words_not_found";

/**
 * Why `findOwnerTurns` found no turns for these quotes: `owner_words_partial` when each quote it
 * misses is only part of a sentence of a kept turn, so quoting the whole sentence is enough;
 * `owner_words_not_found` when any of them is in no kept turn at all.
 */
export async function ownerQuoteRefusal(
  root: string,
  quotes: readonly string[],
  now: Date,
): Promise<OwnerQuoteRefusal> {
  const missing = new Set(quotes);
  if (missing.size === 0) return "owner_words_not_found";
  const addressees = await teamAgentNames(root);
  for (const name of (await names(root)).reverse()) {
    if (expired(name, now)) break;
    const turn = await readOwnerTurn(root, name);
    if (turn === null) continue;
    for (const quote of missing)
      if (
        ownerSaid(turn.turn, quote, addressees) ||
        ownerSaidOnlyPart(turn.turn, quote, addressees)
      )
        missing.delete(quote);
    if (missing.size === 0) return "owner_words_partial";
  }
  return "owner_words_not_found";
}

/**
 * The kept turn whose text has this sha256 digest, as a capture's `promptDigest` names it; `null`
 * when no kept turn has it, as when it is older than seven days.
 */
export async function findOwnerTurnByDigest(
  root: string,
  digest: string,
  now: Date,
): Promise<OwnerTurn | null> {
  const short = digest.slice("sha256:".length, "sha256:".length + 24);
  for (const name of (await names(root)).reverse()) {
    if (expired(name, now)) break;
    if (!name.endsWith(`-${short}.json`)) continue;
    const turn = await readOwnerTurn(root, name);
    if (turn !== null && sha256(turn.turn) === digest) return turn;
  }
  return null;
}

/** The kept turn the app gave this number; `null` when none is kept, as after seven days. */
export async function findOwnerTurnByMessageId(
  root: string,
  messageId: string,
  now: Date,
): Promise<OwnerTurn | null> {
  for (const name of (await names(root)).reverse()) {
    if (expired(name, now)) break;
    const turn = await readOwnerTurn(root, name);
    if (turn?.messageId === messageId) return turn;
  }
  return null;
}

/**
 * Every kept turn, the last one said first, and how many files did not read. A late report keeps a
 * turn after later ones, so a reader that asks what was said before or after another turn takes this
 * order, never the order they were kept in. Turns said at the same time stay in the kept order.
 * A process that asks again and again hands over what it keeps, and only new files are read.
 */
export async function ownerTurnsAsSaid(
  root: string,
  now: Date,
  kept = new OwnerTurnsKept(),
): Promise<{ readonly turns: readonly OwnerTurn[]; readonly unreadable: number }> {
  const listed = (await names(root)).reverse().filter((name) => !expired(name, now));
  const read = await kept.of(root, listed, (name) => readOwnerTurn(root, name));
  const turns = read.filter((turn) => turn !== null);
  const unreadable = read.length - turns.length;
  turns.sort((left, right) => Date.parse(right.recordedAt) - Date.parse(left.recordedAt));
  return { turns, unreadable };
}
