// Which recorded entry the second `Stop` of a turn ends: the one the turn's first `Stop` wrote
// (ADR-0738, "The second `Stop`").
import type { TurnJudgmentEntry } from "@lervo/repository-knowledge-runtime";
import { heldRuleIds } from "@lervo/repository-knowledge-runtime";

import type { TurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import type { TurnIdentity, TurnJudgmentStopInput } from "./turn-judgment-stop.js";
import { TURN_JUDGMENT_HANDLER_LIMIT_MS } from "./turn-judgment-time.js";

export interface FirstStopEntry {
  readonly first: TurnJudgmentEntry;
  /** Earlier turns' entries the same hold named, still waiting for what the turn did about them. */
  readonly named: TurnJudgmentEntry[];
  readonly heldRules: string[];
}

/**
 * - `never_recorded`: the record is read and holds no entry of the turn, so nothing judged it.
 * - `ended`: a second `Stop` already recorded what the turn wrote after its hold.
 * - `unattributed`: the record cannot say whether it holds the turn's entry, or which it is.
 * - `unreadable`: the record exists and cannot be read (ADR-0757).
 */
type FirstStopAnswer = FirstStopEntry | "never_recorded" | "ended" | "unattributed" | "unreadable";

/**
 * The entry the turn's first `Stop` wrote: the one with the turn's key when both `Stop`s name the
 * turn alike. A marked turn's first `Stop` closed the marker when it recorded the turn, so its
 * second names the turn by its prompt, and finds the entry by where that prompt stands: only the
 * turn's own first `Stop` can have read past it. Whatever held the turn, the judgment or another
 * check, the entry is found the same way. An entry that ends before the prompt is an earlier turn's.
 *
 * Where no position tells, the session's newest entry is taken only when the judgment held that
 * turn and no second `Stop` or later first one came between.
 */
export async function firstStopEntry(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  turn: TurnIdentity,
  now: Date,
): Promise<FirstStopAnswer> {
  const record = await ports.readRecord(input.evidenceRoot, now);
  if (record.status === "unreadable") return "unreadable";
  const entries = record.entries;
  const withNamed = (first: TurnJudgmentEntry): FirstStopEntry => ({
    first,
    named: entries.filter((item) => item.heldBy === first.turnKey && item.afterHold === undefined),
    heldRules: heldRuleIds(entries, first.turnKey),
  });
  const marked = entries.find((item) => item.turnKey === turn.turnKey);
  if (marked !== undefined) return withNamed(marked);
  const session = entries.filter((item) => item.sessionDigest === turn.sessionDigest);
  const newest = session.at(-1);
  if (turn.namedBy === "prompt" && turn.transcript !== null) {
    const { path, start } = turn.transcript;
    const past = session
      .filter(({ transcript }) => transcript?.path === path && transcript.end > start)
      .at(-1);
    if (past !== undefined) return past.afterHold === undefined ? withNamed(past) : "ended";
    // An entry that read no transcript has no position, so it may still be this turn's.
    if (newest === undefined || newest.transcript !== null) return "never_recorded";
  }
  const unnamed = turn.namedBy === "marker" ? "never_recorded" : "unattributed";
  if (newest === undefined || newest.held !== true) return unnamed;
  if (newest.afterHold !== undefined) return turn.namedBy === "marker" ? unnamed : "ended";
  if (
    input.transcriptPath !== undefined &&
    newest.transcript !== null &&
    newest.transcript.path !== input.transcriptPath
  )
    return unnamed;
  const notes = await ports
    .readUnrecorded(input.evidenceRoot, now, TURN_JUDGMENT_HANDLER_LIMIT_MS * 60)
    .catch(() => null);
  if (
    notes === null ||
    notes.some((note) => note.sessionDigest === turn.sessionDigest && note.at > newest.at)
  )
    return unnamed;
  return withNamed(newest);
}
