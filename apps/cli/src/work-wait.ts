// `lervo work wait` (ADR-0730): the agent hands its record a wait that outlives its session. With
// `--run`, Lervo runs the agent's program apart from the session and the wait is met when it exits;
// with `--until`, the wait is met at that time; with `--landed`, it is met when the default branch
// holds that commit (ADR-0737). The core then starts the agent's next turn. Lervo names no tool: a
// pull request's checks are the agent's own watch, run with `--run`.
import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";

import { localProcessIdentity, type ProjectStorage } from "@lervo/project-storage";
import {
  handWait,
  MAXIMUM_HANDED_WAIT_HOURS,
  waitForRecord,
  type HandedWaitKind,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger } from "@lervo/repository-knowledge-runtime";

import { BACKGROUND_MARK } from "./background-mark.js";
import { CommandFailure } from "./command-error-output.js";
import { ITEM_ID, WorkUsageError, type WorkValues } from "./work-command-arguments.js";
import { commitToAwait } from "./work-wait-landed.js";
import { recordWaitAnswer, waitAnswer } from "./work-wait-text.js";
import {
  handedWaitDirectory,
  outputPath,
  pruneHandedWaits,
  requestPath,
  writeJson,
  type HandedRunRequest,
} from "./work-wait-files.js";

/** How long `lervo work wait --run` waits for its runner to say that the program started. */
const RUNNER_START_MS = 10_000;
const MINUTE_MS = 60_000;
const LONGEST_MS = MAXIMUM_HANDED_WAIT_HOURS * 60 * MINUTE_MS;

/** A started runner, or why it did not start. */
export type RunnerStart =
  | { readonly ok: true; readonly pid: number; stop(): void }
  | { readonly ok: false; readonly code: string };

/** Starts a runner for the wait in `directory`; tests start their own. */
export type StartRunner = (directory: string, cwd: string) => Promise<RunnerStart>;

export interface WaitInput {
  readonly storage: ProjectStorage;
  /** The repository whose records hold the wait. */
  readonly root: string;
  readonly agent: WorkAgent;
  readonly itemId: string;
  readonly values: WorkValues;
  /** The program after `--`, for `--run`. */
  readonly program: readonly string[];
  readonly cwd: string;
  readonly now: Date;
  readonly executedBy: string | null;
  readonly startRunner?: StartRunner;
}

export interface HandedWait {
  readonly move: WorkMove & { readonly ok: true };
  readonly itemId: string;
  readonly on: HandedWaitKind;
  readonly since: string;
  readonly until: string;
  /** Where a run wait's program writes, or null for any other wait. */
  readonly output: string | null;
  /** The commit a landed wait waits for, in full, or null for any other wait. */
  readonly commit: string | null;
}

/** `90m`, `2h`, or `45s` from now, in milliseconds; null when it is none of those. */
function durationMs(text: string): number | null {
  const match = /^(\d{1,5})(s|m|h)$/u.exec(text);
  if (match === null) return null;
  const unit = { s: 1_000, m: MINUTE_MS, h: 60 * MINUTE_MS }[match[2] as "s" | "m" | "h"];
  return Number(match[1]) * unit;
}

/**
 * When the wait ends: `--until` for a time, `--within` (24 hours by default) for a program, and the
 * longest wait for a commit to land.
 */
function deadlineOf(
  values: WorkValues,
  program: readonly string[],
  now: Date,
): {
  on: HandedWaitKind;
  until: string;
} {
  const run = values.run === true;
  const kinds = [run, values.until !== undefined, values.landed !== undefined];
  if (kinds.filter(Boolean).length !== 1)
    throw new WorkUsageError(
      "Give one of --run -- <program>, --until <time>, and --landed <commit>.",
    );
  if (run && program.length === 0)
    throw new WorkUsageError("Name the program after --, as in --run -- <program> <argument>...");
  if (!run && (program.length > 0 || values.within !== undefined))
    throw new WorkUsageError("--within and a program after -- go with --run.");
  if (values.landed !== undefined)
    return { on: "landed", until: new Date(now.getTime() + LONGEST_MS).toISOString() };
  if (run) {
    const within = values.within === undefined ? LONGEST_MS : durationMs(values.within);
    if (within === null || within < MINUTE_MS || within > LONGEST_MS)
      throw new WorkUsageError(`--within is 1m to ${MAXIMUM_HANDED_WAIT_HOURS}h, as in 90m or 2h.`);
    return { on: "run", until: new Date(now.getTime() + within).toISOString() };
  }
  const text = values.until!;
  const relative = durationMs(text);
  const at = relative === null ? Date.parse(text) : now.getTime() + relative;
  if (Number.isNaN(at) || at < now.getTime() + MINUTE_MS || at > now.getTime() + LONGEST_MS)
    throw new WorkUsageError(
      `--until is a time 1 minute to ${MAXIMUM_HANDED_WAIT_HOURS} hours ahead: a timestamp, or 90m or 2h.`,
    );
  return { on: "time", until: new Date(at).toISOString() };
}

/** A refusal of the records, as the other work commands give it. */
class WaitRefused extends Error {
  constructor(readonly move: WorkMove & { readonly ok: false }) {
    super(move.code);
  }
}

/** What the wait is: its kind, when it ends at the latest, and for a landed wait its commit. */
interface WaitTerms {
  readonly on: HandedWaitKind;
  readonly since: string;
  readonly until: string;
  readonly commit?: string;
}

/** The wait these terms hand the caller's record, judged on `ledger`. */
function handOn(input: WaitInput, terms: WaitTerms, ledger: WorkLedger): WorkMove {
  const { since, ...rest } = terms;
  return handWait(ledger, { itemId: input.itemId, agent: input.agent, now: since, ...rest });
}

function hand(input: WaitInput, terms: WaitTerms): WorkMove {
  const { storage, executedBy } = input;
  return moveWork(storage, (ledger) => handOn(input, terms, ledger), {
    now: terms.since,
    executedBy,
  });
}

/**
 * Hands the record its wait. A run wait's runner starts first, and the wait is written only once
 * the program runs; a wait that cannot be written stops the runner, so nothing runs unwaited for.
 */
export async function handOverWait(input: WaitInput): Promise<HandedWait> {
  const { on, until } = deadlineOf(input.values, input.program, input.now);
  const since = input.now.toISOString();
  const { itemId } = input;
  const landed = input.values.landed;
  const commit = landed === undefined ? null : await commitToAwait(input.root, landed);
  const terms: WaitTerms = { on, since, until, ...(commit === null ? {} : { commit }) };
  // Refused before anything runs, so no program starts for work that is not the caller's move.
  const first = handOn(input, terms, readWorkLedger(input.storage));
  if (!first.ok) throw new WaitRefused(first);
  if (on !== "run") {
    const move = hand(input, terms);
    if (!move.ok) throw new WaitRefused(move);
    return { move, itemId, on, since, until, output: null, commit };
  }
  await pruneHandedWaits(input.root, input.now);
  const directory = handedWaitDirectory(input.root, itemId, since);
  const request: HandedRunRequest = {
    itemId,
    since,
    until,
    program: input.program,
    cwd: input.cwd,
    root: input.root,
    host: runnerHost(),
  };
  await writeJson(requestPath(directory), request);
  const started = await (input.startRunner ?? startRunner)(directory, input.cwd);
  if (!started.ok) {
    await rm(directory, { recursive: true, force: true });
    throw new CommandFailure(
      "work_wait_not_started",
      `Lervo could not start ${input.program[0]!} (${started.code}). Nothing waits.`,
    );
  }
  let move: WorkMove;
  try {
    move = hand(input, terms);
  } catch (error) {
    started.stop();
    throw new CommandFailure(
      "work_wait_unsaved",
      "The wait could not be written, so Lervo stopped the program. Try again.",
      {},
      { cause: error },
    );
  }
  if (!move.ok) {
    started.stop();
    throw new WaitRefused(move);
  }
  return { move, itemId, on, since, until, output: outputPath(directory), commit: null };
}

/** A record wait: the caller's record now waits for `forItemId` (ADR-0737). */
export interface RecordWaitHanded {
  readonly move: WorkMove & { readonly ok: true };
  readonly itemId: string;
  readonly forItemId: string;
}

/** The record `--for` names, which goes with nothing else. */
function recordNamed(values: WorkValues, program: readonly string[]): string {
  const forItemId = values.for!;
  const others = [values.run === true, values.until, values.within, values.landed];
  if (others.some((other) => other !== undefined && other !== false))
    throw new WorkUsageError("--for goes alone, without --run, --within, --until, or --landed.");
  if (program.length > 0) throw new WorkUsageError("--for takes no program after --.");
  if (!ITEM_ID.test(forItemId)) throw new WorkUsageError("--for names a record, as pli_<24 hex>.");
  return forItemId;
}

/** Refuses a `work wait` line that says no one end of the wait, before any record is read. */
export function checkWaitArguments(
  values: WorkValues,
  program: readonly string[],
  now: Date,
): void {
  if (values.for === undefined) deadlineOf(values, program, now);
  else recordNamed(values, program);
}

/**
 * Makes the caller's record wait for another record it is not linked to. Nothing runs and no time
 * is set: the record has the `record` wait until that record ends.
 */
export function handRecordWait(
  input: Pick<
    WaitInput,
    "storage" | "agent" | "itemId" | "values" | "program" | "now" | "executedBy"
  >,
): RecordWaitHanded {
  const forItemId = recordNamed(input.values, input.program);
  const { storage, itemId, agent, executedBy } = input;
  const move = moveWork(storage, (ledger) => waitForRecord(ledger, { itemId, agent, forItemId }), {
    now: input.now.toISOString(),
    executedBy,
  });
  if (!move.ok) throw new WaitRefused(move);
  return { move, itemId, forItemId };
}

export const isWaitRefused = (error: unknown): error is WaitRefused => error instanceof WaitRefused;

/** This process's host, boot, and process namespace, which its runner shares. */
function runnerHost(): HandedRunRequest["host"] {
  const { host, boot, pidNamespace } = localProcessIdentity();
  return { host, boot, pidNamespace };
}

/**
 * The runner, started from this CLI's own entry with Lervo's background mark. The entry runs it
 * before it loads the CLI, so a wait does not hold the whole CLI for up to a day (pli_0a33418a).
 */
export const startRunner: StartRunner = async (directory, cwd) => {
  const entry = process.env.LERVO_CLI_ENTRY ?? process.argv[1];
  if (entry === undefined) return { ok: false, code: "work_wait_entry_unknown" };
  const child = spawn(process.execPath, [entry, "work", "wait-runner", directory], {
    cwd,
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, LERVO_CLI_ENTRY: entry, ...BACKGROUND_MARK },
  });
  const line = await new Promise<string>((resolve) => {
    let said = "";
    const finish = (text: string) => {
      clearTimeout(timer);
      resolve(text);
    };
    const timer = setTimeout(() => finish("failed work_wait_runner_silent"), RUNNER_START_MS);
    child.once("error", () => finish("failed work_wait_runner_unstarted"));
    child.once("exit", () => finish(said.split("\n")[0] || "failed work_wait_runner_ended"));
    child.stdout!.on("data", (chunk: Buffer) => {
      said += chunk.toString("utf8");
      if (said.includes("\n")) finish(said.split("\n")[0]!);
    });
  });
  child.stdout?.destroy();
  child.unref();
  const pid = child.pid;
  // The runner passes the signal to its program, which then ends; its end finds no wait.
  const stop = () => {
    try {
      if (pid !== undefined) process.kill(pid, "SIGTERM");
    } catch {
      // It ended already.
    }
  };
  if (line === "started" && pid !== undefined) return { ok: true, pid, stop };
  stop();
  return { ok: false, code: line.replace(/^failed /u, "") };
};

/**
 * What `lervo work wait` answers: a record wait with `--for`, else a run or a time handed to Lervo.
 * A refusal of the records is thrown as {@link isWaitRefused} tells.
 */
export async function answerWait(
  input: WaitInput,
  json: boolean,
  warnings: readonly string[],
): Promise<string> {
  if (input.values.for !== undefined) {
    const waiting = handRecordWait(input);
    return recordWaitAnswer(waiting.itemId, waiting.forItemId, json, warnings);
  }
  return waitAnswer(await handOverWait(input), input.program, json, warnings);
}
