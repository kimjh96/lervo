// ADR-0968 and ADR-1020: the provider calls of one check of written text, shared by the judgment of
// commits and the review of answers. Opened at the first call, recorded, and held to one bound.
import { boundedConcurrency } from "@lervo/orchestrator";
import { sha256 } from "@lervo/repository-knowledge";
import { recordedJudgmentAsk } from "@lervo/repository-knowledge-runtime";

import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";

/** How long one check's provider calls may take; what they did not reach is tried once more. */
const WRITTEN_CHECK_JUDGMENT_MS = 180_000;
/** When another check takes a claim over: its judgment's time, and what recording it may take. */
export const WRITTEN_CLAIM_EXPIRES_MS = WRITTEN_CHECK_JUDGMENT_MS + 30_000;
/** How long a check waits to claim; past it the next one claims. */
export const WRITTEN_CLAIM_LOCK_WAIT_MS = 200;
/** The model tier that judges written text and reviews what is answered for it. */
const WRITTEN_CHECK_TIER = "balanced";
/** Provider calls of one check running at once. */
const CALLS_AT_ONCE = 3;

export interface WrittenCheckInput {
  evidenceRoot: string;
  executionRoot: string;
  provider: "claude" | "codex";
  providerSessionId: string;
  /**
   * The session only passed through the checkout, so what a commit there broke is recorded for the
   * next call that runs there, and this session is not asked about it. Absent where it stands or
   * committed.
   */
  passing?: boolean;
}

export interface WrittenAskPorts {
  openAsk: OpenTurnJudgmentAsk;
  now(): Date;
  /** The `performance.now()` clock deadlines are on. */
  clock(): number;
}

export function writtenCheckAsk(input: WrittenCheckInput, ports: WrittenAskPorts) {
  const atOnce = boundedConcurrency(CALLS_AT_ONCE);
  const opened = ports
    .openAsk(input.provider, ports.clock() + WRITTEN_CHECK_JUDGMENT_MS, WRITTEN_CHECK_TIER)
    .then((bound) =>
      recordedJudgmentAsk({
        root: input.evidenceRoot,
        ask: bound.ask,
        call: {
          source: "written_check",
          ...bound.judge,
          sessionDigest: sha256(input.providerSessionId),
          turnKey: null,
          wordsEnd: null,
        },
        now: ports.now,
      }),
    );
  return async (...call: Parameters<Awaited<typeof opened>>) => {
    const ask = await opened;
    return atOnce(() => ask(...call));
  };
}
