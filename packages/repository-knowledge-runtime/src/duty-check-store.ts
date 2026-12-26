// ADR-0974: where a duty check trial and each of its turns are kept, in the state every trial over
// turns has (`turn-trial-store.ts`).
import type { DutyCheckTurn } from "./duty-check.js";
import { isCount, isObject, turnTrialStore } from "./turn-trial-store.js";

const isPlace = (place: unknown): boolean =>
  isObject(place) &&
  isObject(place.entry) &&
  (place.entry.kind === "rule" || place.entry.kind === "lesson") &&
  typeof place.entry.id === "string" &&
  typeof place.entry.title === "string" &&
  typeof place.entry.contentHash === "string" &&
  typeof place.at === "string" &&
  (place.decision === "context" || place.decision === "deny") &&
  (place.duties === null || (isObject(place.duties) && typeof place.duties.text === "string"));

export const dutyCheckStore = turnTrialStore<DutyCheckTurn>(
  "duty-check",
  (turn) =>
    (turn.arm === "ask" || turn.arm === "control") &&
    Array.isArray(turn.places) &&
    turn.places.every(isPlace) &&
    isCount(turn.pastLimit) &&
    isCount(turn.noRoom),
);
