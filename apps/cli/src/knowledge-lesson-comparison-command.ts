// `lervo knowledge lesson-comparison start --days <1-14> | stop | report` (ADR-0928): starts and
// ends a trial of the comparison with an agent's lessons, and counts what each of its arms did.
// Whether a turn broke a lesson is not known here: readers grade the listed turns.
import {
  LESSON_COMPARISON_ARMS,
  LESSON_HOLD_STATES,
  readLessonComparisonTrial,
  readLessonComparisonTurns,
  startLessonComparisonTrial,
  turnTrialRuns,
  writeLessonComparisonTrial,
  type LessonComparisonArm,
  type LessonComparisonTurn,
  type LessonHoldState,
  type TurnTrial,
  type TurnTrialOutside,
  type TurnTrialRead,
} from "@lervo/repository-knowledge-runtime";

import { runTurnTrialCommand } from "./turn-trial-command.js";
import type { CliIo } from "./types.js";

interface ArmCounts {
  sessions: number;
  turns: number;
  /** Covered calls, held ones among them. */
  calls: number;
  holds: Record<LessonHoldState, number>;
  /** Calls that ran uncompared because their turn had all its holds. */
  pastLimit: number;
}

export interface LessonComparisonReport {
  schemaVersion: 1;
  trial: (TurnTrial & { running: boolean }) | null;
  arms: Record<LessonComparisonArm, ArmCounts>;
  /** Covered calls that ran uncompared and are in no arm. */
  outside: TurnTrialOutside;
  unreadableFiles: number;
  /** The trial's turns, for the readers who grade them. */
  turns: LessonComparisonTurn[];
}

export function lessonComparisonReport(
  trial: TurnTrial | null,
  { turns, outside, unreadable }: TurnTrialRead<LessonComparisonTurn>,
  now: Date,
): LessonComparisonReport {
  const counts = (arm: LessonComparisonArm): ArmCounts => {
    const own = turns.filter((turn) => turn.arm === arm);
    const holds = own.flatMap((turn) => turn.holds);
    const inState = (state: LessonHoldState) => holds.filter((hold) => hold.state === state).length;
    return {
      sessions: new Set(own.map(({ session }) => session)).size,
      turns: own.length,
      calls: own.reduce((sum, turn) => sum + turn.calls, 0),
      holds: Object.fromEntries(
        LESSON_HOLD_STATES.map((state) => [state, inState(state)]),
      ) as ArmCounts["holds"],
      pastLimit: own.reduce((sum, turn) => sum + turn.pastLimit, 0),
    };
  };
  return {
    schemaVersion: 1,
    trial: trial === null ? null : { ...trial, running: turnTrialRuns(trial, now) },
    arms: { compare: counts("compare"), control: counts("control") },
    outside,
    unreadableFiles: unreadable,
    turns,
  };
}

function formatReport({ trial, arms, outside, unreadableFiles }: LessonComparisonReport): string {
  if (trial === null) return "No lesson comparison trial was started here.\n";
  const lines = [
    `Lesson comparison trial ${trial.id}: ${trial.startedAt} to ${trial.endsAt} (${trial.running ? "running" : "ended"})`,
  ];
  for (const arm of LESSON_COMPARISON_ARMS) {
    const { sessions, turns, calls, holds, pastLimit } = arms[arm];
    lines.push(`  ${arm}: ${turns} turns in ${sessions} sessions · ${calls} covered calls`);
    if (arm === "compare")
      lines.push(
        `    held ${LESSON_HOLD_STATES.reduce((sum, state) => sum + holds[state], 0)}: sent unchanged ${holds.sent_same} · sent changed ${holds.sent_changed} · answered by a call that may not have read it ${holds.unclear} · not sent again ${holds.waiting}`,
        `    calls run past the turn's limit ${pastLimit}`,
      );
  }
  lines.push(
    `  Outside both arms: calls with no named turn ${outside.unnamedTurn} · calls after the trial was full ${outside.trialFull} · files that do not read ${unreadableFiles}`,
    "  Whether these turns broke a lesson is not judged here.",
  );
  return `${lines.join("\n")}\n`;
}

/** `lervo knowledge lesson-comparison (start --days <1-14> | stop | report)`. */
export function runKnowledgeLessonComparison(args: string[], io: CliIo): Promise<number> {
  return runTurnTrialCommand(
    {
      label: "Lesson comparison",
      idPrefix: "lct",
      store: {
        readTrial: readLessonComparisonTrial,
        writeTrial: writeLessonComparisonTrial,
        startTrial: startLessonComparisonTrial,
        readTurns: readLessonComparisonTurns,
      },
      report: lessonComparisonReport,
      format: formatReport,
    },
    args,
    io,
  );
}
