// What the owner wrote in one agent's conversation before some message or time, in the order it was
// said: for the writer and the check of a rule (ADR-0953), and for a work call (ADR-0882).
import type { EarlierOwnerTurn } from "@lervo/repository-knowledge";

import { ownerTurnsAsSaid, type OwnerTurn } from "./instruction-capture-owner-turn.js";
import type { OwnerTurnsKept } from "./instruction-capture-owner-turns-kept.js";
import { boundedUtf8Tail } from "./instruction-capture-private-file.js";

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
  const { turns } = await ownerTurnsAsSaid(root, input.now);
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

const wordsTurn = (turn: OwnerTurn, words: string): OwnerWordsTurn => ({
  messageId: turn.messageId ?? null,
  saidAt: turn.recordedAt,
  words,
  cut: turn.turn.length - words.length,
});

/** Gathers kept turns newest first within the per-turn and total bounds. */
class OwnerWordsGathered {
  private readonly turns: OwnerWordsTurn[] = [];
  private total = 0;
  private beyondBound = 0;
  unaddressed = 0;

  constructor(private readonly unreadable: number) {}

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
    this.turns.push(wordsTurn(turn, words));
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
  const { turns, unreadable } = await ownerTurnsAsSaid(root, input.now);
  const gathered = new OwnerWordsGathered(unreadable);
  const through = input.through.getTime();
  for (const turn of turns) {
    if (Date.parse(turn.recordedAt) > through) continue;
    if (turn.addressedAgentId === undefined) gathered.unaddressed += 1;
    else if (turn.addressedAgentId === input.agentId) gathered.add(turn);
  }
  return gathered.reading();
}

/**
 * ADR-1057: every kept message of the owner's whose number is wanted, newest first, each cut to the
 * per-turn bound. The number alone chooses it, so one that names no agent is among them, and no
 * total bound hides an older one: the caller looks for a message, it does not show them all.
 */
export async function ownerWordsNumbered(
  root: string,
  input: { readonly isWanted: (messageId: string) => boolean; readonly now: Date },
): Promise<Pick<OwnerWordsReading, "turns" | "unreadable">> {
  const { turns, unreadable } = await ownerTurnsAsSaid(root, input.now);
  const wanted = turns.filter(
    ({ messageId }) => messageId !== undefined && input.isWanted(messageId),
  );
  return {
    turns: wanted.map((turn) =>
      wordsTurn(turn, cutBetweenCharacters(turn.turn, MAXIMUM_OWNER_WORDS_PER_TURN)),
    ),
    unreadable,
  };
}

/**
 * ADR-0882: the owner's message with this number first, then what the owner wrote before it in the
 * same agent's conversation, as `ownerWordsTo` reads them. `null` when no kept turn has the number,
 * as after seven days; a file that did not read may have been it, and is counted. `kept` is what a
 * resident process has read already, so it does not read every kept turn again for each call.
 */
export async function ownerWordsFrom(
  root: string,
  input: { readonly messageId: string; readonly now: Date },
  kept?: OwnerTurnsKept,
): Promise<OwnerWordsReading | { readonly missing: true; readonly unreadable: number }> {
  const { turns, unreadable } = await ownerTurnsAsSaid(root, input.now, kept);
  const at = turns.findIndex(({ messageId }) => messageId === input.messageId);
  if (at < 0) return { missing: true, unreadable };
  const gathered = new OwnerWordsGathered(unreadable);
  const named = turns[at]!;
  gathered.add(named);
  // A turn that names no agent is shown alone: no other turn is known to be in its conversation.
  if (named.addressedAgentId === undefined) return gathered.reading();
  for (const turn of turns.slice(at + 1))
    if (turn.addressedAgentId === undefined) gathered.unaddressed += 1;
    else if (turn.addressedAgentId === named.addressedAgentId) gathered.add(turn);
  return gathered.reading();
}
