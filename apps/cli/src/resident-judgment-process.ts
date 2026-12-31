// The resident's side of the process that judges beside its cycles (ADR-1147).
import { spawn, type ChildProcess } from "node:child_process";

import type {
  ResidentJudgmentKind,
  ResidentJudgmentResults,
  RunResidentJudgment,
} from "@lervo/repository-knowledge-runtime";

import { KNOWLEDGE_BACKGROUND_TEXT as TEXT } from "./knowledge-background-text.js";
import {
  ABANDONED_JUDGMENT_MILLISECONDS,
  JUDGMENT_WORKER_FLAG,
  type JudgmentMessage,
} from "./resident-judgment-worker.js";
import { residentProcess, residentWorkerProgram } from "./resident-process.js";
import { ResidentProcessError } from "./resident-process-error.js";
import { receivedFailure } from "./resident-process-failure.js";
import { slowRequestWatch, type SlowRequest } from "./slow-request-watch.js";

export interface ResidentJudgmentProcess {
  judge: RunResidentJudgment;
  /** Ends the process; a pass still waited for fails with `resident_judgment_stopped`. */
  stop(): void;
}

/** It stays in the resident's own background band: whatever the owner runs comes before it. */
function startJudgmentWorker(): ChildProcess {
  const program = residentWorkerProgram(JUDGMENT_WORKER_FLAG);
  if (program === null)
    throw new ResidentProcessError("resident_judgment_entry_unknown", TEXT.judgmentWithoutCommand);
  return spawn(program.command, program.args, { stdio: ["ignore", "ignore", "inherit", "ipc"] });
}

/** Starts the judging process of one resident, which hears of a pass left long without an answer. */
export type StartResidentJudgments = (
  onSlow: (slow: SlowRequest) => void,
) => ResidentJudgmentProcess;

export function residentJudgmentProcess(
  onSlow: (slow: SlowRequest) => void,
  start: () => ChildProcess = startJudgmentWorker,
): ResidentJudgmentProcess {
  const slow = slowRequestWatch(onSlow);
  const worker = residentProcess<JudgmentMessage>({
    start,
    abandonedMilliseconds: ABANDONED_JUDGMENT_MILLISECONDS,
    errors: {
      stopped: () => new ResidentProcessError("resident_judgment_stopped", TEXT.judgmentStopped),
      unstarted: (cause) =>
        new ResidentProcessError(
          "resident_judgment_process_unstarted",
          TEXT.judgmentUnstarted(cause.code),
          { cause },
        ),
      ended: (code, signal) =>
        new ResidentProcessError(
          "resident_judgment_process_ended",
          TEXT.judgmentProcessEnded(code, signal),
        ),
    },
    // A failure that did not end the pass is no answer to it.
    message(message) {
      if (!("reported" in message)) slow.answered(message.id);
    },
    lost: () => slow.cleared(),
  });
  return {
    judge: <Kind extends ResidentJudgmentKind>(
      kind: Kind,
      call: Parameters<RunResidentJudgment>[1],
      { signal, onFailure }: Parameters<RunResidentJudgment>[2],
    ) =>
      worker.ask<ResidentJudgmentResults[Kind]>({
        request: { kind, call },
        signal,
        asked: (id) => slow.asked(id, call.repositoryRoot),
        heard(message) {
          if ("reported" in message) {
            onFailure(receivedFailure(message.reported));
            return null;
          }
          return message.ok
            ? { value: message.result as ResidentJudgmentResults[Kind] }
            : { error: receivedFailure(message.failure) };
        },
      }),
    stop: worker.stop,
  };
}
