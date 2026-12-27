// `lervo knowledge duties` (ADR-0974). With a rule's or lesson's ID it keeps what the agent wrote
// about each duty of that text, which a trial's tool answers ask for. `start --days <1-14> | stop |
// report` runs the trial and counts what each of its arms did. Whether a turn broke the text is not
// known here: readers grade the listed places.
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { sha256 } from "@lervo/repository-knowledge";
import {
  DUTY_CHECK_ARMS,
  dutyCheckStore,
  turnTrialRuns,
  withDuties,
  type DutiesRecorded,
  type DutyCheckArm,
  type DutyCheckTurn,
  type TurnTrial,
  type TurnTrialOutside,
  type TurnTrialRead,
} from "@lervo/repository-knowledge-runtime";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { knowledgeCommandIdentity } from "./knowledge-session-identity.js";
import { sessionOpenTerminalTurn } from "./terminal-open-turns.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { runTurnTrialCommand } from "./turn-trial-command.js";
import { knowledgeUsage } from "./knowledge-usage.js";
import type { CliIo } from "./types.js";

const TRIAL_ACTIONS = new Set(["start", "stop", "report"]);
/** Several times the longest duties the replay's agents wrote for one text (1,482 bytes). */
const MAXIMUM_DUTIES_BYTES = 16 * 1024;
const LOCK_WAIT_MS = 2_000;

interface ArmCounts {
  sessions: number;
  turns: number;
  places: number;
  /** Places whose call was refused with the text, the others ran with it. */
  denied: number;
  rules: number;
  lessons: number;
  /** Places the agent recorded duties for; the control arm is never asked. */
  recorded: number;
  pastLimit: number;
  noRoom: number;
}

export interface DutyCheckReport {
  schemaVersion: 1;
  trial: (TurnTrial & { running: boolean }) | null;
  arms: Record<DutyCheckArm, ArmCounts>;
  /** Answers that gave a text and are in no arm. */
  outside: TurnTrialOutside;
  unreadableFiles: number;
  /** The trial's turns, for the readers who grade them. */
  turns: DutyCheckTurn[];
}

function dutyCheckReport(
  trial: TurnTrial | null,
  { turns, outside, unreadable }: TurnTrialRead<DutyCheckTurn>,
  now: Date,
): DutyCheckReport {
  const counts = (arm: DutyCheckArm): ArmCounts => {
    const own = turns.filter((turn) => turn.arm === arm);
    const places = own.flatMap((turn) => turn.places);
    return {
      sessions: new Set(own.map(({ session }) => session)).size,
      turns: own.length,
      places: places.length,
      denied: places.filter(({ decision }) => decision === "deny").length,
      rules: places.filter(({ entry }) => entry.kind === "rule").length,
      lessons: places.filter(({ entry }) => entry.kind === "lesson").length,
      recorded: places.filter(({ duties }) => duties !== null).length,
      pastLimit: own.reduce((sum, turn) => sum + turn.pastLimit, 0),
      noRoom: own.reduce((sum, turn) => sum + turn.noRoom, 0),
    };
  };
  return {
    schemaVersion: 1,
    trial: trial === null ? null : { ...trial, running: turnTrialRuns(trial, now) },
    arms: { ask: counts("ask"), control: counts("control") },
    outside,
    unreadableFiles: unreadable,
    turns,
  };
}

function formatReport({ trial, arms, outside, unreadableFiles }: DutyCheckReport): string {
  if (trial === null) return "No duty check trial was started here.\n";
  const lines = [
    `Duty check trial ${trial.id}: ${trial.startedAt} to ${trial.endsAt} (${trial.running ? "running" : "ended"})`,
  ];
  for (const arm of DUTY_CHECK_ARMS) {
    const { sessions, turns, places, denied, rules, lessons, recorded, pastLimit, noRoom } =
      arms[arm];
    lines.push(
      `  ${arm}: ${places} places in ${turns} turns of ${sessions} sessions · rules ${rules} · lessons ${lessons} · refused calls ${denied}`,
      ...(arm === "ask" ? [`    duties recorded ${recorded} of ${places}`] : []),
      `    not named: past the turn's limit ${pastLimit} · no room in the answer ${noRoom}`,
    );
  }
  lines.push(
    `  Outside both arms: answers with no named turn ${outside.unnamedTurn} · answers after the trial was full ${outside.trialFull} · files that do not read ${unreadableFiles}`,
    "  Whether these turns broke a text is not judged here.",
  );
  return `${lines.join("\n")}\n`;
}

/** Why duties an agent sent were not kept, though nothing failed. */
type NotKept = "no_trial" | "no_session" | "no_turn" | Exclude<DutiesRecorded, "recorded">;

const NOT_KEPT: Record<NotKept, string> = {
  no_trial: "no duty check trial runs here",
  no_session: "Lervo cannot name the session that ran this command",
  no_turn: "Lervo cannot name this session's turn",
  not_asked: "this turn was not asked for them",
  already_recorded: "this turn's first record of them stays",
};

async function keepDuties(
  evidenceRoot: string,
  entryId: string,
  text: string,
): Promise<"recorded" | NotKept> {
  const now = new Date();
  const trial = await dutyCheckStore.readTrial(evidenceRoot);
  if (trial === null || !turnTrialRuns(trial, now)) return "no_trial";
  const identity = await knowledgeCommandIdentity(process.env);
  if (identity.status !== "agent") return "no_session";
  const digest = sha256(`${identity.provider}\0${identity.providerSessionId}`);
  const open = await sessionOpenTerminalTurn(evidenceRoot, digest, now);
  if (open === null) return "no_turn";
  const result = await dutyCheckStore.updateTurn<DutiesRecorded>(
    evidenceRoot,
    { trialId: trial.id, key: open.contextEventId },
    (current) => {
      if (current === null) return { turn: null, result: "not_asked" };
      const kept = withDuties(current, entryId, { at: now.toISOString(), text });
      return kept.result === "recorded" ? kept : { turn: null, result: kept.result };
    },
    { waitMs: LOCK_WAIT_MS },
  );
  return result ?? "not_asked";
}

/**
 * Keeps the duties on standard input. What is not kept for a plain reason exits 0, so the step an
 * agent put behind this command still runs; what fails, or cannot be read, exits 1.
 */
async function recordDuties(args: string[], io: CliIo): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: { root: { type: "string" } },
    });
    const [entryId, ...rest] = positionals;
    if (entryId === undefined || rest.length > 0)
      throw new CommandUsageError(
        "Name one of start, stop, or report, or the ID of one rule or lesson.",
      );
    const text = (await io.stdin?.(MAXIMUM_DUTIES_BYTES))?.trim() ?? "";
    if (text === "") throw new Error("Write the duties on standard input, one line for each.");
    const { evidenceRoot } = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const result = await keepDuties(evidenceRoot, entryId, text);
    io.stdout(
      result === "recorded"
        ? `Recorded the duties of ${entryId}.\n`
        : `Did not keep the duties of ${entryId}: ${NOT_KEPT[result]}.\n`,
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json: false, usage: knowledgeUsage });
    return 1;
  }
}

/** `lervo knowledge duties (<entry-id> | start --days <1-14> | stop | report)`. */
export function runKnowledgeDuties(args: string[], io: CliIo): Promise<number> {
  if (!args.some((arg) => TRIAL_ACTIONS.has(arg))) return recordDuties(args, io);
  return runTurnTrialCommand(
    {
      label: "Duty check",
      idPrefix: "dct",
      store: dutyCheckStore,
      report: dutyCheckReport,
      format: formatReport,
    },
    args,
    io,
  );
}
