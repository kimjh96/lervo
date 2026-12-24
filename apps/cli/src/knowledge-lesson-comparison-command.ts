// `lervo knowledge lesson-comparison start --days <1-14> | stop | report` (ADR-0928): starts and
// ends a trial of the comparison with an agent's lessons, and counts what each of its arms did.
// Whether a turn broke a lesson is not known here: readers grade the listed turns.
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  LESSON_COMPARISON_ARMS,
  lessonTrialRuns,
  MAXIMUM_LESSON_TRIAL_DAYS,
  readLessonComparisons,
  readLessonComparisonTrial,
  writeLessonComparisonTrial,
  type LessonComparisonArm,
  type LessonComparisonOutcome,
  type LessonComparisonRecord,
  type LessonComparisonTrial,
  type LessonComparisonTurn,
} from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

const DAY_MS = 86_400_000;

interface ArmCounts {
  sessions: number;
  turns: number;
  calls: number;
  callsDropped: number;
  outcomes: Record<LessonComparisonOutcome, number>;
}

export interface LessonComparisonReport {
  schemaVersion: 1;
  trial: (LessonComparisonTrial & { running: boolean }) | null;
  arms: Record<LessonComparisonArm, ArmCounts>;
  /** Of every session with a record: turns dropped for space and calls no turn was named for. */
  turnsDropped: number;
  unplacedCalls: number;
  unreadableSessions: number;
  /** The trial's turns, for the readers who grade them. */
  turns: (Pick<LessonComparisonRecord, "provider" | "agentId" | "transcriptPath"> &
    LessonComparisonTurn)[];
}

export function lessonComparisonReport(
  trial: LessonComparisonTrial | null,
  read: { records: readonly LessonComparisonRecord[]; unreadable: number },
  now: Date,
): LessonComparisonReport {
  const counts = (arm: LessonComparisonArm): ArmCounts => {
    const sessions = read.records
      .map(({ turns }) => turns.filter((turn) => turn.trialId === trial?.id && turn.arm === arm))
      .filter((turns) => turns.length > 0);
    const turns = sessions.flat();
    const outcomes: ArmCounts["outcomes"] = {
      counted: 0,
      held: 0,
      sent_same: 0,
      sent_changed: 0,
      answers_hold: 0,
      past_limit: 0,
    };
    for (const call of turns.flatMap((turn) => turn.calls)) outcomes[call.outcome] += 1;
    const callsDropped = turns.reduce((sum, turn) => sum + turn.callsDropped, 0);
    const kept = turns.reduce((sum, turn) => sum + turn.calls.length, 0);
    return {
      sessions: sessions.length,
      turns: turns.length,
      calls: kept + callsDropped,
      callsDropped,
      outcomes,
    };
  };
  return {
    schemaVersion: 1,
    trial: trial === null ? null : { ...trial, running: lessonTrialRuns(trial, now) },
    arms: { compare: counts("compare"), control: counts("control") },
    turnsDropped: read.records.reduce((sum, record) => sum + record.turnsDropped, 0),
    unplacedCalls: read.records.reduce((sum, record) => sum + record.unplacedCalls, 0),
    unreadableSessions: read.unreadable,
    turns: read.records.flatMap(({ provider, agentId, transcriptPath, turns }) =>
      turns
        .filter((turn) => turn.trialId === trial?.id)
        .map((turn) => ({ provider, agentId, transcriptPath, ...turn })),
    ),
  };
}

function formatReport(report: LessonComparisonReport): string {
  const { trial } = report;
  if (trial === null) return "No lesson comparison trial was started here.\n";
  const lines = [
    `Lesson comparison trial ${trial.id}: ${trial.startedAt} to ${trial.endsAt} (${trial.running ? "running" : "ended"})`,
  ];
  for (const arm of LESSON_COMPARISON_ARMS) {
    const { sessions, turns, calls, callsDropped, outcomes } = report.arms[arm];
    const held = outcomes.held + outcomes.sent_same + outcomes.sent_changed;
    lines.push(
      `  ${arm}: ${turns} turns in ${sessions} sessions · ${calls} covered calls${callsDropped > 0 ? ` (${callsDropped} not kept)` : ""}`,
    );
    if (arm === "compare")
      lines.push(
        `    held ${held}: sent unchanged ${outcomes.sent_same} · sent changed ${outcomes.sent_changed} · not sent again ${outcomes.held} · run past the turn's limit ${outcomes.past_limit}`,
      );
  }
  lines.push(
    `  Outside both arms: calls with no named turn ${report.unplacedCalls} · turns not kept ${report.turnsDropped} · session files that do not read ${report.unreadableSessions}`,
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
  await writeLessonComparisonTrial(root, trial);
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
      const report = lessonComparisonReport(
        await readLessonComparisonTrial(evidenceRoot),
        await readLessonComparisons(evidenceRoot),
        now,
      );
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
