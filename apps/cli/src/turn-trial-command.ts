// `start --days <1-14> | stop | report` of a trial over agents' turns (ADR-0928, ADR-0974): one
// trial of its kind at a time in a repository. Each kind brings its own store and its own report.
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  MAXIMUM_TURN_TRIAL_DAYS,
  turnTrialRuns,
  type TurnTrial,
  type TurnTrialRead,
  type TurnTrialStore,
  type TurnTrialTurn,
} from "@lervo/repository-knowledge-runtime";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { knowledgeUsage } from "./knowledge-usage.js";
import type { CliIo } from "./types.js";

const DAY_MS = 86_400_000;

/** What one kind of trial brings to the command. */
export interface TurnTrialKind<Turn extends TurnTrialTurn, Report> {
  /** Its name in a sentence, such as `Lesson comparison`. */
  label: string;
  /** What its trial IDs start with. */
  idPrefix: string;
  store: Pick<TurnTrialStore<Turn>, "readTrial" | "writeTrial" | "startTrial" | "readTurns">;
  report(trial: TurnTrial | null, read: TurnTrialRead<Turn>, now: Date): Report;
  format(report: Report): string;
}

function trialDays(value: string | undefined): number {
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > MAXIMUM_TURN_TRIAL_DAYS)
    throw new Error(`--days takes a whole number from 1 to ${MAXIMUM_TURN_TRIAL_DAYS}.`);
  return days;
}

/** `(start --days <1-14> | stop | report) [--root <path>] [--json]` for one kind of trial. */
export async function runTurnTrialCommand<Turn extends TurnTrialTurn, Report>(
  { label, idPrefix, store, report, format }: TurnTrialKind<Turn, Report>,
  args: string[],
  io: CliIo,
): Promise<number> {
  const json = args.includes("--json");

  async function start(root: string, days: number, now: Date): Promise<TurnTrial> {
    const current = await store.readTrial(root);
    if (current !== null && turnTrialRuns(current, now))
      throw new Error(`Trial ${current.id} runs until ${current.endsAt}. Stop it first.`);
    const trial = {
      id: `${idPrefix}_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
      startedAt: now.toISOString(),
      endsAt: new Date(now.getTime() + days * DAY_MS).toISOString(),
    };
    await store.startTrial(root, trial);
    return trial;
  }

  async function stop(root: string, now: Date): Promise<TurnTrial> {
    const current = await store.readTrial(root);
    if (current === null || !turnTrialRuns(current, now))
      throw new Error(`No ${label.toLowerCase()} trial runs here.`);
    const trial = { ...current, endsAt: now.toISOString() };
    await store.writeTrial(root, trial);
    return trial;
  }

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
      throw new CommandUsageError("Name one of start, stop, or report.");
    if (action !== "start" && values.days !== undefined)
      throw new Error("--days goes only with start.");
    const now = new Date();
    // The trial is the host's: a linked worktree starts and reads the registered checkout's.
    const { evidenceRoot } = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    if (action === "report") {
      const trial = await store.readTrial(evidenceRoot);
      const read =
        trial === null
          ? { turns: [], outside: { unnamedTurn: 0, trialFull: 0 }, unreadable: 0 }
          : await store.readTurns(evidenceRoot, trial.id);
      const counted = report(trial, read, now);
      io.stdout(json ? `${JSON.stringify(counted, null, 2)}\n` : format(counted));
      return 0;
    }
    const trial =
      action === "start"
        ? await start(evidenceRoot, trialDays(values.days), now)
        : await stop(evidenceRoot, now);
    io.stdout(
      json
        ? `${JSON.stringify(trial, null, 2)}\n`
        : `${label} trial ${trial.id} ${action === "start" ? "runs until" : "ended at"} ${trial.endsAt}.\n`,
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json, usage: knowledgeUsage });
    return 1;
  }
}
