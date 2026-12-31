// ADR-1151: a suite that failed in the background band is judged once more outside it.
import { messageText } from "@lervo/message-catalog";
import { hasBackgroundBand, programInBand } from "@lervo/node-work-admission";
import { VERIFICATION_TIMED_OUT } from "@lervo/repository-knowledge";
import type {
  runVerificationSuite,
  RunVerificationSuiteOptions,
  RunVerificationSuiteResult,
} from "@lervo/verification";

import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { VERIFICATION_FAILED } from "./verification-failure-status.js";
import { convergenceVerificationFailure } from "./verification-outcome.js";

/** The failures too little of a core gives as well as a wrong source does. */
const NEEDS_A_CORE: ReadonlySet<string> = new Set([VERIFICATION_FAILED, VERIFICATION_TIMED_OUT]);

export interface SuiteJudgmentPorts {
  run: typeof runVerificationSuite;
  /** Says that a suite is judged again, and why. */
  report: (text: string) => void;
  platform: NodeJS.Platform;
}

/**
 * Runs a suite where the resident runs, and gives that result unless a command of it failed or ran
 * out of time. A test with a time limit of its own fails there when the Mac is busy, whatever the
 * sources say, so such a failure is no verdict: the suite runs once more as an application does, and
 * that result stands. A command that could not start needs no core and is not tried again. When the
 * cycle was stopped before the second run, nothing judged the sources, so the suite is cancelled, and
 * the failure names the first run's result, which says what had failed.
 */
export async function suiteJudgedOutsideTheBand(
  input: Parameters<typeof runVerificationSuite>[0],
  options: RunVerificationSuiteOptions,
  ports: SuiteJudgmentPorts,
): Promise<RunVerificationSuiteResult> {
  const first = await ports.run(input, options);
  if (!hasBackgroundBand(ports.platform) || first.result.status !== "failed") return first;
  const code = convergenceVerificationFailure(first.result, first.resultArtifact.contentHash)?.code;
  if (code === undefined || !NEEDS_A_CORE.has(code)) return first;
  if (input.signal?.aborted === true)
    throw Object.assign(new KnowledgeConvergenceRuntimeError("knowledge_cancelled"), {
      dependencyHash: first.resultArtifact.contentHash,
    });
  const startedAt = performance.now();
  let verdict = "unfinished";
  try {
    const second = await ports.run(input, {
      ...options,
      startedAs: (program) => programInBand(program, "application", ports.platform),
    });
    verdict = second.result.status;
    return second;
  } finally {
    ports.report(
      messageText("verification.judgedAgain", {
        suite: input.suite.suiteId,
        code,
        first: first.resultArtifact.contentHash,
        verdict,
        seconds: Math.round((performance.now() - startedAt) / 1_000),
      }),
    );
  }
}
