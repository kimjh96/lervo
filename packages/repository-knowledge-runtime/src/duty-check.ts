// ADR-0974: the check of a rule's or lesson's duties before the next step. An agent that has just
// been given a text breaks it all the same, because nothing makes it say what the text asks of the
// step it is about to take. Asked to write each duty with its evidence first, it broke 0 of 92 such
// steps in a replay, where it had broken 68. Whether that holds in real work is unknown, so it runs
// only in a trial, and a trial leaves half of its turns alone. This module is the record's shape
// and the pure decisions on it; `duty-check-store.ts` keeps it.
import { inFirstTrialHalf, type TurnTrialTurn } from "./turn-trial.js";

/** A trial's turns are either asked for the duties or only recorded. */
export const DUTY_CHECK_ARMS = ["ask", "control"] as const;
export type DutyCheckArm = (typeof DUTY_CHECK_ARMS)[number];

/** Places one turn can have, in both arms alike; a backstop on what a turn is asked. */
export const MAXIMUM_DUTY_PLACES = 4;

/** The rule or lesson whose text an answer gave in full. */
export interface DutyEntry {
  kind: "rule" | "lesson";
  id: string;
  /** A rule's title or a lesson's subject, as the answer's text shows it. */
  title: string;
  /** The text it had then, which the readers grade against. */
  contentHash: string;
}

/** One answer that gave a text in full at a step that changes something. */
export interface DutyPlace {
  entry: DutyEntry;
  /** The provider's ID of the call it answered, which finds it in the transcript. */
  toolUseId: string | null;
  at: string;
  /** Whether that call ran with the text or was refused with it. */
  decision: "context" | "deny";
  /** What the agent recorded for the text, in its own words; null while it recorded nothing. */
  duties: { at: string; text: string } | null;
}

export interface DutyCheckTurn extends TurnTrialTurn {
  arm: DutyCheckArm;
  places: DutyPlace[];
  /** Answers not named because the turn had its {@link MAXIMUM_DUTY_PLACES} places. */
  pastLimit: number;
  /** Answers not named because the provider's limit left the request no room, in either arm. */
  noRoom: number;
}

/** The arm of a turn: half of a trial's turns each, told by the turn's name alone. */
export function dutyCheckArm(trialId: string, turnKey: string): DutyCheckArm {
  return inFirstTrialHalf(trialId, turnKey) ? "ask" : "control";
}

export interface GivenAnswer extends Omit<TurnTrialTurn, "key" | "openedAt"> {
  turn: { key: string; openedAt: string };
  entry: DutyEntry;
  toolUseId: string | null;
  decision: DutyPlace["decision"];
  /** Whether the request fits the answer; asked in both arms, so they lose the same places. */
  fits: boolean;
  now: Date;
}

const isEntry = (place: DutyPlace, { id, contentHash }: DutyEntry) =>
  place.entry.id === id && place.entry.contentHash === contentHash;

/**
 * The turn with the place one answer makes, and whether the answer asks for the entry's duties. A
 * text the turn already has a place for makes no second one: its duties were asked for once.
 */
export function placeAnswer(
  current: DutyCheckTurn | null,
  { turn: { key, openedAt }, entry, toolUseId, decision, fits, now, ...session }: GivenAnswer,
): { turn: DutyCheckTurn; asks: boolean } {
  const { trialId, provider, session: sessionDigest, agentId, transcriptPath } = session;
  const turn: DutyCheckTurn = current ?? {
    key,
    trialId,
    openedAt,
    provider,
    session: sessionDigest,
    agentId,
    transcriptPath,
    arm: dutyCheckArm(trialId, key),
    places: [],
    pastLimit: 0,
    noRoom: 0,
  };
  if (turn.places.some((place) => isEntry(place, entry))) return { turn, asks: false };
  if (turn.places.length >= MAXIMUM_DUTY_PLACES)
    return { turn: { ...turn, pastLimit: turn.pastLimit + 1 }, asks: false };
  if (!fits) return { turn: { ...turn, noRoom: turn.noRoom + 1 }, asks: false };
  const place: DutyPlace = { entry, toolUseId, at: now.toISOString(), decision, duties: null };
  return { turn: { ...turn, places: [...turn.places, place] }, asks: turn.arm === "ask" };
}

/** The turn without a place whose answer never went out, so its text was given to no one there. */
export function withoutUnsentPlace(
  turn: DutyCheckTurn,
  { entry, now }: Pick<GivenAnswer, "entry" | "now">,
): DutyCheckTurn {
  const at = now.toISOString();
  return {
    ...turn,
    places: turn.places.filter(
      (place) => place.duties !== null || place.at !== at || !isEntry(place, entry),
    ),
  };
}

/** What became of duties an agent sent: kept, already there, or for a text it was not asked about. */
export type DutiesRecorded = "recorded" | "already_recorded" | "not_asked";

/** The turn with the duties an agent wrote for the text `entryId`, asked for last. */
export function withDuties(
  turn: DutyCheckTurn,
  entryId: string,
  duties: { at: string; text: string },
): { turn: DutyCheckTurn; result: DutiesRecorded } {
  const index =
    turn.arm === "ask" ? turn.places.findLastIndex(({ entry }) => entry.id === entryId) : -1;
  if (index === -1) return { turn, result: "not_asked" };
  const place = turn.places[index]!;
  // The first record was written before the step; a later one may describe what already ran.
  if (place.duties !== null) return { turn, result: "already_recorded" };
  return {
    turn: { ...turn, places: turn.places.with(index, { ...place, duties }) },
    result: "recorded",
  };
}
