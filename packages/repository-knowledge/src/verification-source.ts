import { inOneOrder } from "@lervo/name-order-contract";
import type { EventStore } from "@lervo/storage-contract";
import { recentVerificationCompletions } from "./verification-completions.js";
import { isUnverifiableEvidence } from "./evidence-read-errors.js";
import type { RepositorySupplementalSource } from "./types.js";
import {
  evidenceRead,
  unverifiableEvidence,
  MAX_TOTAL_RESULT_BYTES,
  type Unbindable,
  type VerificationResultReads,
  verifiedCompletion,
} from "./verification-result-reading.js";

export {
  type LoadVerificationSuite,
  VERIFICATION_RESULT_SOURCE_ADAPTER,
} from "./verification-result-reading.js";

interface VerificationSourceInput extends VerificationResultReads {
  events: Pick<EventStore, "latest" | "list">;
}

/** The verification results an interactive reader keeps, and how many it left out (ADR-0649). */
export interface TolerantVerificationResultSources {
  readonly sources: RepositorySupplementalSource[];
  /** Recorded results whose CAS original, suite file, or event binding could not be verified. */
  readonly omittedCount: number;
}

/**
 * Returns the recorded results of the most recent verifications through the observed head,
 * newest first within 16 MiB, in verification-ID order. Older results are left out rather than
 * failing (ADR-0554); every returned result is bound to its CAS original and event, and to its
 * current suite when the evidence root defines it unchanged. A result whose suite the evidence
 * root lacks or has changed is validated historically, as recorded (ADR-0649).
 */
export async function collectVerificationResultSources(
  input: VerificationSourceInput,
): Promise<RepositorySupplementalSource[]> {
  return (await collectVerifiedResults(input, "fail")).sources;
}

/**
 * ADR-0649: the same verified results for an interactive reader, such as `lervo knowledge query`,
 * that must still return rules. A result that cannot be bound, such as one whose CAS original is
 * gone, is left out and counted instead of failing the corpus. An unverifiable event history still
 * fails as `knowledge_evidence_source_invalid`, and a busy store or a bug throws as itself.
 */
export async function collectVerificationResultSourcesTolerantly(
  input: VerificationSourceInput,
): Promise<TolerantVerificationResultSources> {
  return collectVerifiedResults(input, "omit");
}

async function collectVerifiedResults(
  input: VerificationSourceInput,
  unbindable: Unbindable,
): Promise<TolerantVerificationResultSources> {
  const completions = await evidenceRead(unbindable, () => {
    const latest = input.events.latest();
    if (latest === null) return [];
    if (!Number.isSafeInteger(latest.seq) || latest.seq < 1) return unverifiableEvidence();
    return recentVerificationCompletions(input.events, latest.seq);
  });

  const sources: RepositorySupplementalSource[] = [];
  let omittedCount = 0;
  let totalBytes = 0;
  for (const event of completions) {
    let source: RepositorySupplementalSource | "beyond_window";
    try {
      const room = MAX_TOTAL_RESULT_BYTES - totalBytes;
      source = await verifiedCompletion(event, input, room, unbindable);
    } catch (error) {
      if (unbindable === "fail" || !isUnverifiableEvidence(error)) throw error;
      omittedCount += 1;
      continue;
    }
    // The byte window keeps the newest results; this and every older result are left out.
    if (source === "beyond_window") break;
    totalBytes += Buffer.byteLength(source.content);
    sources.push(source);
  }
  return {
    sources: sources.sort((left, right) => inOneOrder(left.path, right.path)),
    omittedCount,
  };
}
