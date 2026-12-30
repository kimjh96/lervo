// ADR-0875: runs a judgment's provider calls and records each one. Recording never changes what a
// call answers and never fails it: a record that cannot be written leaves the call as it is, and the
// day's report counts a judged turn with no recorded call as unknown.
import { randomUUID } from "node:crypto";

import {
  recordJudgmentCallEnd,
  recordJudgmentCallStart,
  type JudgmentCallEnd,
  type JudgmentCallStart,
} from "./judgment-call-record.js";
import type { OwnerRuleTurnAsk, OwnerRuleTurnCallAnswer } from "./owner-rule-turn-judge.js";

function endOf(answer: OwnerRuleTurnCallAnswer): JudgmentCallEnd {
  if (answer.status === "failed") {
    if (answer.notCalled === true) return { status: "not_called", tokens: null };
    return { status: answer.reason === "timeout" ? "timeout" : "failed", tokens: null };
  }
  const usage = answer.usage ?? null;
  return {
    status: "answered",
    tokens:
      usage === null
        ? null
        : {
            inputTokens: usage.inputTokens,
            cachedInputTokens: usage.cachedInputTokens,
            outputTokens: usage.outputTokens,
          },
  };
}

/** An ask that answers as `ask` does and records each call under `root`. */
export function recordedJudgmentAsk(input: {
  root: string;
  ask: OwnerRuleTurnAsk;
  call: Omit<JudgmentCallStart, "id" | "at" | "stage">;
  /** The model a call that asks for the strong tier runs on; without it, `call.model`. */
  strongModel?: string | null | undefined;
  now: () => Date;
}): OwnerRuleTurnAsk {
  return async (request) => {
    const start: JudgmentCallStart = {
      id: randomUUID(),
      at: input.now().toISOString(),
      stage: request.stage,
      ...input.call,
      ...(request.tier === "strong" && input.strongModel !== undefined
        ? { model: input.strongModel }
        : {}),
    };
    // Written beside the call, so the judgment waits for no disk before it asks.
    const started = recordJudgmentCallStart(input.root, start).catch(() => undefined);
    const answer = await input.ask(request);
    await started;
    await recordJudgmentCallEnd(input.root, start, endOf(answer)).catch(() => undefined);
    return answer;
  };
}
