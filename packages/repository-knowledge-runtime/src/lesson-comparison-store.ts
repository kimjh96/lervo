// ADR-0928: where a lesson comparison trial and each of its turns are kept, in the state every
// trial over turns has (`turn-trial-store.ts`).
import { LESSON_HOLD_STATES, type LessonComparisonTurn } from "./lesson-comparison.js";
import { isCount, isObject, turnTrialStore } from "./turn-trial-store.js";

const isHold = (hold: unknown): boolean =>
  isObject(hold) &&
  isObject(hold.draft) &&
  Array.isArray(hold.kinds) &&
  Array.isArray(hold.refused) &&
  LESSON_HOLD_STATES.some((state) => state === hold.state);

export const {
  readTrial: readLessonComparisonTrial,
  writeTrial: writeLessonComparisonTrial,
  startTrial: startLessonComparisonTrial,
  countUnnamedTurn: countUnnamedTurnCall,
  updateTurn: updateLessonComparisonTurn,
  readTurns: readLessonComparisonTurns,
} = turnTrialStore<LessonComparisonTurn>(
  "lesson-comparison",
  (turn) =>
    (turn.arm === "compare" || turn.arm === "control") &&
    isCount(turn.lessons) &&
    isObject(turn.firstCall) &&
    isCount(turn.calls) &&
    isCount(turn.pastLimit) &&
    Array.isArray(turn.holds) &&
    turn.holds.every(isHold),
);
