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
  type EarlierOwnerTurn,
} from "@lervo/repository-knowledge";

import { countLongOwnerTurn } from "./instruction-capture-long-turns.js";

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
  await writePrivate(root, OWNER_TURN_ROOT, `${time}-${digest}.json`, record);
  return "kept";
}

const readOwnerTurn = async (root: string, name: string) =>
  ownerTurn(
    await readPrivate(resolve(root, OWNER_TURN_ROOT, name), MAXIMUM_OWNER_TURN_RECORD_BYTES),
  );

function ownerTurn(value: unknown): OwnerTurn | null {
  const record = value as Partial<OwnerTurn> | null;
  return record !== null &&
    typeof record === "object" &&
    typeof record.turn === "string" &&
    typeof record.recordedAt === "string" &&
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

/** ADR-0953: the most earlier messages of the owner's that go with the words of one rule. */
export const MAXIMUM_EARLIER_OWNER_TURNS = 4;
/** ADR-0953: the most of one earlier message, and of the reply it answered; each end is kept. */
export const MAXIMUM_EARLIER_OWNER_TURN_BYTES = 2_048;

/**
 * ADR-0953: what the owner wrote just before the messages with these numbers, each in the same
 * agent's conversation, oldest first. The nearest message before each number comes first when the
 * bound leaves some out. A message that names no agent, or is no longer kept, has none: which
 * conversation it was in is unknown.
 */
export async function ownerTurnsBefore(
  root: string,
  input: { readonly messageIds: ReadonlyArray<string | null>; readonly now: Date },
): Promise<EarlierOwnerTurn[]> {
  const wanted = new Set(input.messageIds.filter((id) => id !== null));
  if (wanted.size === 0) return [];
  // Newest first, as every reader of the kept turns takes them.
  const turns: OwnerTurn[] = [];
  for (const name of (await names(root)).reverse()) {
    if (expired(name, input.now)) break;
    const turn = await readOwnerTurn(root, name);
    if (turn !== null) turns.push(turn);
  }
  const isWanted = (turn: OwnerTurn) => turn.messageId !== undefined && wanted.has(turn.messageId);
  const before = turns.flatMap((turn, at) =>
    isWanted(turn) && turn.addressedAgentId !== undefined
      ? [
          turns
            .slice(at + 1)
            .filter(
              (other) => other.addressedAgentId === turn.addressedAgentId && !isWanted(other),
            ),
        ]
      : [],
  );
  const chosen = new Set<OwnerTurn>();
  for (let step = 0; step < MAXIMUM_EARLIER_OWNER_TURNS; step += 1)
    for (const conversation of before) {
      const turn = conversation[step];
      if (turn !== undefined && chosen.size < MAXIMUM_EARLIER_OWNER_TURNS) chosen.add(turn);
    }
  return turns
    .filter((turn) => chosen.has(turn))
    .reverse()
    .map((turn) => ({
      ownerTurn: boundedUtf8Tail(turn.turn, MAXIMUM_EARLIER_OWNER_TURN_BYTES),
      precedingAgentTurn:
        turn.precedingAgentTurn === null
          ? null
          : boundedUtf8Tail(turn.precedingAgentTurn, MAXIMUM_EARLIER_OWNER_TURN_BYTES),
    }));
}

/** ADR-0882: the most of one owner's turn an agent is shown, in UTF-16 code units. */
export const MAXIMUM_OWNER_WORDS_PER_TURN = 2_000;
/** ADR-0882: the most of the owner's words one reading gives, all turns together. */
export const MAXIMUM_OWNER_WORDS_TOTAL = 8_000;

export interface OwnerWordsTurn {
  readonly messageId: string | null;
  readonly saidAt: string;
  /** The turn's words, cut to the per-turn bound. */
  readonly words: string;
  /** How many characters of the turn the bound left out; 0 when it is whole. */
  readonly cut: number;
}

export interface OwnerWordsReading {
  /** Newest first, the owner's turns in this agent's conversation at or before the time. */
  readonly turns: readonly OwnerWordsTurn[];
  /** Kept turns left out because the total bound was reached. */
  readonly beyondBound: number;
  /** Kept files that did not read as a turn; each may have been one to this agent. */
  readonly unreadable: number;
  /** Kept turns at or before the time that name no agent, as those kept before ADR-0882. */
  readonly unaddressed: number;
}

/**
 * The text cut to at most `room` code units, never inside a surrogate pair: a lone surrogate is no
 * character, and a reader that decodes strictly, as the app's core link does, refuses the line.
 */
function cutBetweenCharacters(text: string, room: number): string {
  const cut = text.slice(0, room);
  const last = cut.charCodeAt(cut.length - 1);
  return cut.length < text.length && last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** Gathers kept turns newest first within the per-turn and total bounds. */
class OwnerWordsGathered {
  private readonly turns: OwnerWordsTurn[] = [];
  private total = 0;
  private beyondBound = 0;
  unreadable = 0;
  unaddressed = 0;

  add(turn: OwnerTurn): void {
    const room = Math.min(MAXIMUM_OWNER_WORDS_PER_TURN, MAXIMUM_OWNER_WORDS_TOTAL - this.total);
    if (room <= 0) {
      this.beyondBound += 1;
      return;
    }
    const words = cutBetweenCharacters(turn.turn, room);
    // The room left holds only half of the turn's first character: none of it fits.
    if (words.length === 0 && turn.turn.length > 0) {
      this.beyondBound += 1;
      return;
    }
    this.total += words.length;
    this.turns.push({
      messageId: turn.messageId ?? null,
      saidAt: turn.recordedAt,
      words,
      cut: turn.turn.length - words.length,
    });
  }

  reading(): OwnerWordsReading {
    const { turns, beyondBound, unreadable, unaddressed } = this;
    return { turns, beyondBound, unreadable, unaddressed };
  }
}

/**
 * ADR-0882: what the owner wrote in one agent's conversation, newest first, at or before a time and
 * within seven days. Only words the app numbered are kept, so Lervo's notices and other agents'
 * messages are never among them. A store that cannot be listed throws; a file that does not read is
 * counted, never taken as no words.
 */
export async function ownerWordsTo(
  root: string,
  input: { readonly agentId: string; readonly through: Date; readonly now: Date },
): Promise<OwnerWordsReading> {
  const gathered = new OwnerWordsGathered();
  const through = input.through.getTime();
  for (const name of (await names(root)).reverse()) {
    if (expired(name, input.now)) break;
    const turn = await readOwnerTurn(root, name);
    if (turn === null) gathered.unreadable += 1;
    else if (!(Date.parse(turn.recordedAt) <= through)) continue;
    else if (turn.addressedAgentId === undefined) gathered.unaddressed += 1;
    else if (turn.addressedAgentId === input.agentId) gathered.add(turn);
  }
  return gathered.reading();
}

/**
 * ADR-0882: the owner's message with this number first, then what the owner wrote before it in the
 * same agent's conversation, as `ownerWordsTo` reads them. `null` when no kept turn has the number,
 * as after seven days; a file that did not read may have been it, and is counted.
 */
export async function ownerWordsFrom(
  root: string,
  input: { readonly messageId: string; readonly now: Date },
): Promise<OwnerWordsReading | { readonly missing: true; readonly unreadable: number }> {
  const gathered = new OwnerWordsGathered();
  let agentId: string | null | undefined;
  for (const name of (await names(root)).reverse()) {
    if (expired(name, input.now)) break;
    const turn = await readOwnerTurn(root, name);
    if (turn === null) gathered.unreadable += 1;
    else if (agentId === undefined) {
      if (turn.messageId !== input.messageId) continue;
      gathered.add(turn);
      // A turn that names no agent is shown alone: no other turn is known to be in its conversation.
      agentId = turn.addressedAgentId ?? null;
      if (agentId === null) break;
    } else if (turn.addressedAgentId === undefined) gathered.unaddressed += 1;
    else if (turn.addressedAgentId === agentId) gathered.add(turn);
  }
  return agentId === undefined
    ? { missing: true, unreadable: gathered.unreadable }
    : gathered.reading();
}
