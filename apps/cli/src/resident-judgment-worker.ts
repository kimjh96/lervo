// The process that runs the residents' judgments beside their cycles (ADR-1147). Only a resident
// starts it.
import type {
  ResidentJudgmentCall,
  ResidentJudgmentKind,
  ResidentJudgmentResults,
  RunResidentJudgment,
} from "@lervo/repository-knowledge-runtime";

import { CommandUsageError } from "./command-error-output.js";
import { KNOWLEDGE_BACKGROUND_TEXT } from "./knowledge-background-text.js";
import { sentFailure, type ProcessFailure } from "./resident-process-failure.js";
import type { ResidentChannel } from "./resident-process.js";

/** `lervo knowledge worker <this>`: serves the resident that started it, over its channel. */
export const JUDGMENT_WORKER_FLAG = "--judgments";

/** How long a pass that was given up on may still take to put its work away. */
export const ABANDONED_JUDGMENT_MILLISECONDS = 5_000;

export type JudgmentRequest =
  | { id: number; kind: ResidentJudgmentKind; call: ResidentJudgmentCall }
  | { id: number; abandoned: true };
export type JudgmentMessage =
  | { id: number; ok: true; result: ResidentJudgmentResults[ResidentJudgmentKind] }
  | { id: number; ok: false; failure: ProcessFailure }
  /** A failure that did not end the pass; the pass's own answer still follows. */
  | { id: number; reported: ProcessFailure };

/**
 * Runs each pass it is asked for, beside the others: every one waits for the provider most of its
 * time, and their admission lets one call at a time through. Ends once the resident is gone and the
 * passes it left were given up, so no provider call outlives the resident that would read it.
 */
export async function serveResidentJudgments(
  judge: RunResidentJudgment,
  channel: ResidentChannel = process,
): Promise<void> {
  if (channel.send === undefined)
    throw new CommandUsageError(KNOWLEDGE_BACKGROUND_TEXT.judgmentsWithoutResident);
  const running = new Map<number, { stop: AbortController; ended: Promise<void> }>();
  // A resident that is gone reads no answer; its end is this process's end.
  const tell = (message: JudgmentMessage) =>
    void channel.send!(message, undefined, undefined, () => undefined);
  const pass = async (
    id: number,
    kind: ResidentJudgmentKind,
    call: ResidentJudgmentCall,
    signal: AbortSignal,
  ) => {
    try {
      const onFailure = (error: unknown) => tell({ id, reported: sentFailure(error) });
      tell({ id, ok: true, result: await judge(kind, call, { signal, onFailure }) });
    } catch (error) {
      tell({ id, ok: false, failure: sentFailure(error) });
    } finally {
      running.delete(id);
    }
  };
  await new Promise<void>((resolve) => {
    channel.on("message", (raw: unknown) => {
      const request = raw as JudgmentRequest;
      if ("abandoned" in request) return running.get(request.id)?.stop.abort();
      const stop = new AbortController();
      running.set(request.id, {
        stop,
        ended: pass(request.id, request.kind, request.call, stop.signal),
      });
    });
    channel.on("disconnect", resolve);
  });
  const left = [...running.values()];
  for (const { stop } of left) stop.abort();
  let patience: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(left.map(({ ended }) => ended)),
    new Promise((resolve) => (patience = setTimeout(resolve, ABANDONED_JUDGMENT_MILLISECONDS))),
  ]);
  clearTimeout(patience);
}
