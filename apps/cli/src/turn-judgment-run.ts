// One turn's judgment over a stretch of its transcript, and the entry it leaves (ADR-0738). The
// first `Stop`, the second, and the knowledge resident's idle pass all judge a turn this way; they
// differ only in which stretch, which rules, and how much time.
import type { OwnerRuleTurnEvidence } from "@lervo/repository-knowledge";
import {
  judgeOwnerRuleTurn,
  type TurnRangeJudgment,
  turnJudgmentEvidence,
  type OwnerRuleTurnAsk,
  type TurnJudgmentEntry,
  type TurnTranscript,
} from "@lervo/repository-knowledge-runtime";

import type { TurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import type { TurnJudgmentRule } from "./turn-judgment-rules.js";

/** One turn to judge: its entry, the stretch of transcript, and the rules it is judged against. */
export interface TurnJudgmentJob {
  entry: TurnJudgmentEntry;
  range: { path: string; start: number; end?: number } | null;
  /** The last message the provider reported, when the turn just ended; null for an earlier turn. */
  lastMessage: string | null;
  openWork: OwnerRuleTurnEvidence["openWork"];
  rules: TurnJudgmentRule[];
  /** The stretch already read, or null when it could not be; absent reads it here. */
  read?: TurnTranscript | null;
}

export type { TurnRangeJudgment } from "@lervo/repository-knowledge-runtime";

export async function judgeTurnRange(
  job: TurnJudgmentJob,
  provider: string,
  executionRoot: string,
  ports: Pick<TurnJudgmentStopPorts, "reading" | "transcript">,
  ask: OwnerRuleTurnAsk,
): Promise<TurnRangeJudgment> {
  const reading = ports.reading(provider);
  const transcript =
    job.range === null || reading?.turnMessages === undefined
      ? null
      : job.read !== undefined
        ? job.read
        : await ports.transcript(job.range.path, job.range.start, job.range.end);
  // A turn whose words the adapter could read is never judged on less than them.
  if (job.range !== null && reading?.turnMessages !== undefined && transcript === null)
    return {
      judgment: { status: "unchecked", reason: "transcript_unreadable" },
      end: null,
      basis: "turn",
    };
  const evidence = turnJudgmentEvidence({
    reading,
    transcript,
    lastMessage: job.lastMessage,
    executionRoot,
    openWork: job.openWork,
  });
  const judgment = await judgeOwnerRuleTurn({ rules: job.rules, evidence, ask });
  return { judgment, end: transcript?.end ?? null, basis: evidence.basis };
}
