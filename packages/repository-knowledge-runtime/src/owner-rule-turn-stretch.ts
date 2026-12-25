// The stretch of transcript a new turn judgment owns (ADR-0744, "A prompt inside a turn keeps the
// turn's range"). An open-turn marker is closed by the turn's observation, not by its judgment, so
// a turn that was judged but never observed hands its start on to the next marker. The record knows
// what was judged, so the start is settled here and each line is judged once.
import type { TurnJudgmentEntry } from "./owner-rule-turn-judgment-entry.js";

/**
 * `entry`, starting no earlier than the end of what the session's other recorded turns read of the
 * same transcript, their words after a hold included. An unchecked turn's stretch is still that
 * turn's: the resident judges it. An end past the entry's own is of a transcript since replaced.
 */
export function withUnjudgedStretch(
  entry: TurnJudgmentEntry,
  recorded: readonly TurnJudgmentEntry[],
): TurnJudgmentEntry {
  const own = entry.transcript;
  if (own === null) return entry;
  let start = own.start;
  for (const other of recorded) {
    if (other.sessionDigest !== entry.sessionDigest || other.turnKey === entry.turnKey) continue;
    for (const read of [other.transcript, other.afterHold?.transcript])
      if (read != null && read.path === own.path && read.end <= own.end)
        start = Math.max(start, read.end);
  }
  return start === own.start ? entry : { ...entry, transcript: { ...own, start } };
}
