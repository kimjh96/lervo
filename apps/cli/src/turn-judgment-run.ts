// One turn's judgment over a stretch of its transcript, and the entry it leaves (ADR-0738). The
// first `Stop`, the second, and the knowledge resident's idle pass all judge a turn this way; they
// differ only in which stretch, which rules, and how much time.
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import type { OwnerRuleTurnEvidence } from "@lervo/repository-knowledge";
import {
  judgeOwnerRuleTurn,
  type TurnRangeJudgment,
  turnJudgmentEvidence,
  type OwnerRuleTurnAsk,
  type TurnJudgmentEntry,
  type TurnTranscript,
  type TurnWrittenRecord,
} from "@lervo/repository-knowledge-runtime";

import type { TurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import type { TurnJudgmentRule } from "./turn-judgment-rules.js";

/** One turn to judge: its entry, the stretch of transcript, and the rules it is judged against. */
export interface TurnJudgmentJob {
  entry: TurnJudgmentEntry;
  range: { path: string; start: number; end?: number } | null;
  /** The last message the provider reported, when the turn just ended; null when none was. */
  lastMessage: string | null;
  /** Null when the turn is judged for promises and its open records could not be read. */
  openWork: OwnerRuleTurnEvidence["openWork"] | null;
  rules: TurnJudgmentRule[];
  /** The stretch already read, or null when it could not be; absent reads it here. */
  read?: TurnTranscript | null;
  /** Judges the work the agent gave out in the stretch, beside its rules (ADR-0883). */
  scopes?: ((records: readonly TurnWrittenRecord[]) => Promise<void>) | null;
}

export type { TurnRangeJudgment } from "@lervo/repository-knowledge-runtime";

/** The records the job's agent wrote in the stretch read; null when they could not be read. */
async function writtenIn(
  job: TurnJudgmentJob,
  reading: KnowledgeDeliveryReading | null,
  transcript: TurnTranscript | null,
  root: string,
  ports: Pick<TurnJudgmentStopPorts, "writtenRecords">,
): Promise<TurnWrittenRecord[] | null> {
  const { agentId, session } = job.entry;
  const conversationId = session?.conversationId ?? null;
  if (transcript === null || reading === null || job.range === null) return [];
  if (agentId === null || conversationId === null || job.rules.length === 0) return [];
  return ports
    .writtenRecords({
      root,
      agent: { agentId, conversationId },
      reading,
      path: job.range.path,
      from: job.range.start,
      lines: transcript.lines,
      starts: transcript.starts,
    })
    .catch(() => null);
}

export async function judgeTurnRange(
  job: TurnJudgmentJob,
  provider: string,
  executionRoot: string,
  ports: Pick<TurnJudgmentStopPorts, "reading" | "transcript" | "writtenRecords">,
  ask: OwnerRuleTurnAsk,
): Promise<TurnRangeJudgment> {
  const reading = ports.reading(provider);
  // ADR-0747: a promise is never judged against no records because they could not be read.
  if (job.openWork === null)
    return {
      judgment: { status: "unchecked", reason: "work_unreadable" },
      end: null,
      basis: reading?.turnMessages === undefined ? "last_message" : "turn",
    };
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
  const records = await writtenIn(job, reading, transcript, executionRoot, ports);
  // ADR-0877: nor is a turn judged as if it wrote no records because they could not be read.
  if (records === null)
    return {
      judgment: { status: "unchecked", reason: "work_unreadable" },
      end: null,
      basis: "turn",
    };
  const evidence = turnJudgmentEvidence({
    reading,
    transcript,
    lastMessage: job.lastMessage,
    executionRoot,
    openWork: job.openWork,
    records,
  });
  const [judgment] = await Promise.all([
    judgeOwnerRuleTurn({ rules: job.rules, evidence, ask }),
    job.scopes?.(records),
  ]);
  return { judgment, end: transcript?.end ?? null, basis: evidence.basis };
}
