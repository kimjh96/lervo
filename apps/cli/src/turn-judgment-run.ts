// One turn's judgment over a stretch of its transcript, and the entry it leaves (ADR-0738). The
// first `Stop`, the second, and the knowledge resident's idle pass all judge a turn this way; they
// differ only in which stretch, which rules, and how much time.
import type { OwnerRuleTurnEvidence } from "@lervo/repository-knowledge";
import {
  judgeOwnerRuleTurn,
  turnJudgmentEvidence,
  type OwnerRuleTurnAsk,
  type OwnerRuleTurnJudgment,
  type TurnJudgmentEntry,
  type TurnTranscript,
} from "@lervo/repository-knowledge-runtime";

import type { TurnJudgmentJudge } from "./turn-judgment-ask.js";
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

export interface TurnRangeJudgment {
  judgment: OwnerRuleTurnJudgment;
  /** Where the stretch that was read ends, or null when none was read. */
  end: number | null;
  basis: "turn" | "last_message";
}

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

/** The entry a judgment leaves: judged with each rule's result, or unchecked with its reason. */
export function judgedEntry(
  entry: TurnJudgmentEntry,
  rules: readonly TurnJudgmentRule[],
  result: TurnRangeJudgment,
  judge: TurnJudgmentJudge,
  now: Date,
): TurnJudgmentEntry {
  const transcript =
    entry.transcript === null || result.end === null
      ? entry.transcript
      : { ...entry.transcript, end: result.end };
  const { reason: _reason, ...base } = {
    ...entry,
    updatedAt: now.toISOString(),
    judge,
    basis: result.basis,
    transcript,
  };
  if (result.judgment.status === "unchecked")
    return {
      ...base,
      status: "unchecked",
      reason: result.judgment.reason,
      rules: rules.map(({ ruleId, contentHash }) => ({ ruleId, contentHash, result: "unchecked" })),
    };
  const hashes = new Map(rules.map((rule) => [rule.ruleId, rule.contentHash]));
  return {
    ...base,
    status: "judged",
    rules: result.judgment.rules.map(({ ruleId, result: outcome }) => ({
      ruleId,
      contentHash: hashes.get(ruleId) ?? "",
      result: outcome,
    })),
    violations: result.judgment.violations,
  };
}
