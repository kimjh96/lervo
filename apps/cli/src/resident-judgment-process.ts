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

export function residentJudgmentProcess(
  start: () => ChildProcess = startJudgmentWorker,
): ResidentJudgmentProcess {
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
