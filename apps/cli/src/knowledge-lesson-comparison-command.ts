// `lervo knowledge lesson-comparison start --days <1-14> | stop | report` (ADR-0928): starts and
// ends a trial of the comparison with an agent's lessons, and counts what each of its arms did.
// Whether a turn broke a lesson is not known here: readers grade the listed turns.
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  LESSON_COMPARISON_ARMS,
  LESSON_HOLD_STATES,
  lessonTrialRuns,
  MAXIMUM_LESSON_TRIAL_DAYS,
  readLessonComparisonTrial,
  readLessonComparisonTurns,
  startLessonComparisonTrial,
  writeLessonComparisonTrial,
  type LessonComparisonArm,
  type LessonComparisonOutside,
  type LessonComparisonRead,
  type LessonComparisonTrial,
  type LessonComparisonTurn,
  type LessonHoldState,
} from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

const DAY_MS = 86_400_000;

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
  trial: (LessonComparisonTrial & { running: boolean }) | null;
  arms: Record<LessonComparisonArm, ArmCounts>;
  /** Covered calls that ran uncompared and are in no arm. */
  outside: LessonComparisonOutside;
  unreadableFiles: number;
  /** The trial's turns, for the readers who grade them. */
  turns: LessonComparisonTurn[];
}

export function lessonComparisonReport(
  trial: LessonComparisonTrial | null,
  { turns, outside, unreadable }: LessonComparisonRead,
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
    trial: trial === null ? null : { ...trial, running: lessonTrialRuns(trial, now) },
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

function trialDays(value: string | undefined): number {
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > MAXIMUM_LESSON_TRIAL_DAYS)
    throw new Error(`--days takes a whole number from 1 to ${MAXIMUM_LESSON_TRIAL_DAYS}.`);
  return days;
}

async function startTrial(root: string, days: number, now: Date): Promise<LessonComparisonTrial> {
  const current = await readLessonComparisonTrial(root);
  if (current !== null && lessonTrialRuns(current, now))
    throw new Error(`Trial ${current.id} runs until ${current.endsAt}. Stop it first.`);
  const trial = {
    id: `lct_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
    startedAt: now.toISOString(),
    endsAt: new Date(now.getTime() + days * DAY_MS).toISOString(),
  };
  await startLessonComparisonTrial(root, trial);
  return trial;
}

async function stopTrial(root: string, now: Date): Promise<LessonComparisonTrial> {
  const current = await readLessonComparisonTrial(root);
  if (current === null || !lessonTrialRuns(current, now))
    throw new Error("No lesson comparison trial runs here.");
  const trial = { ...current, endsAt: now.toISOString() };
  await writeLessonComparisonTrial(root, trial);
  return trial;
}

/** `lervo knowledge lesson-comparison (start --days <1-14> | stop | report)`. */
export async function runKnowledgeLessonComparison(args: string[], io: CliIo): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        days: { type: "string" },
        root: { type: "string" },
        json: { type: "boolean" },
      },
    });
    const [action, ...rest] = positionals;
    if (rest.length > 0 || !["start", "stop", "report"].includes(action ?? ""))
      throw new Error("Name one of start, stop, or report.");
    if (action !== "start" && values.days !== undefined)
      throw new Error("--days goes only with start.");
    const now = new Date();
    // The trial is the host's: a linked worktree starts and reads the registered checkout's.
    const { evidenceRoot } = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    if (action === "report") {
      const trial = await readLessonComparisonTrial(evidenceRoot);
      const read =
        trial === null
          ? { turns: [], outside: { unnamedTurn: 0, trialFull: 0 }, unreadable: 0 }
          : await readLessonComparisonTurns(evidenceRoot, trial.id);
      const report = lessonComparisonReport(trial, read, now);
      io.stdout(json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
      return 0;
    }
    const trial =
      action === "start"
        ? await startTrial(evidenceRoot, trialDays(values.days), now)
        : await stopTrial(evidenceRoot, now);
    io.stdout(
      json
        ? `${JSON.stringify(trial, null, 2)}\n`
        : `Lesson comparison trial ${trial.id} ${action === "start" ? "runs until" : "ended at"} ${trial.endsAt}.\n`,
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json });
    return 1;
  }
}
