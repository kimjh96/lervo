import type { EventEnvelope, VerificationResult, VerificationSuite } from "@lervo/schemas";
import type { ArtifactStore } from "@lervo/storage-contract";
import {
  validateHistoricalVerificationResult,
  validateVerificationResult,
  verificationResultBytes,
  verificationSha256,
  verificationSuiteHash,
} from "@lervo/verification-contract";

import { isUnverifiableEvidence } from "./evidence-read-errors.js";
import type { RepositorySupplementalSource } from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";

export const VERIFICATION_RESULT_SOURCE_ADAPTER = "verification-result-v1+event-cas";

const MAX_RESULT_BYTES = 1024 * 1024;
/** The content bytes of the newest results a collection keeps. */
export const MAX_TOTAL_RESULT_BYTES = 16 * 1024 * 1024;

/**
 * The suite as the evidence root's checkout defines it, or null when that checkout has none, as
 * for a result recorded from another checkout's branch or a suite renamed or deleted since.
 */
export type LoadVerificationSuite = (suiteId: string) => Promise<VerificationSuite | null>;

/** Fails a reader whose recorded evidence cannot be verified. */
export function unverifiableEvidence(): never {
  throw new RepositoryKnowledgeError(
    "knowledge_evidence_source_invalid",
    "The verification evidence source cannot be verified safely and completely.",
  );
}

/** Whether a result that cannot be bound fails its reader or is left out (ADR-0649). */
export type Unbindable = "fail" | "omit";

/**
 * Runs one read of recorded evidence, translating its failure into the evidence error. When
 * omitting, only a failure of the evidence itself is translated: a busy store or a bug surfaces
 * as itself, so it is never reported as unverifiable evidence (ADR-0649).
 */
export async function evidenceRead<T>(
  unbindable: Unbindable,
  read: () => T | Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (unbindable === "omit" && !isUnverifiableEvidence(error)) throw error;
    return unverifiableEvidence();
  }
}

/** What reading one recorded result needs beside its completion event. */
export interface VerificationResultReads {
  artifacts: Pick<ArtifactStore, "get">;
  loadSuite: LoadVerificationSuite;
}

/**
 * The evidence source of one completion, bound to its CAS original and event, and to its current
 * suite when the evidence root defines it unchanged; `beyond_window` when it has more bytes than
 * the window has `room`.
 */
export async function verifiedCompletion(
  event: EventEnvelope,
  input: VerificationResultReads,
  room: number,
  unbindable: Unbindable,
): Promise<RepositorySupplementalSource | "beyond_window"> {
  const [bytes, suite] = await boundResultInputs(event, input, unbindable);
  return bytes.byteLength > room ? "beyond_window" : verifiedResultSource(event, bytes, suite);
}

/** The completion's CAS original and, when the evidence root defines it, its current suite. */
async function boundResultInputs(
  event: EventEnvelope,
  input: VerificationResultReads,
  unbindable: Unbindable,
): Promise<[Uint8Array, VerificationSuite | null]> {
  const payload = event.payload;
  const suiteId = payload.suiteId;
  const resultArtifactId = payload.resultArtifactId;
  const resultContentHash = payload.resultContentHash;
  if (
    typeof suiteId !== "string" ||
    typeof resultArtifactId !== "string" ||
    typeof resultContentHash !== "string" ||
    !/^sha256:[a-f0-9]{64}$/u.test(resultContentHash) ||
    resultArtifactId !== `art_${resultContentHash.slice("sha256:".length)}`
  )
    return unverifiableEvidence();
  const uri = `lervo-cas://sha256/${resultContentHash.slice("sha256:".length)}`;
  const found = await evidenceRead(unbindable, () =>
    Promise.all([input.artifacts.get(uri), input.loadSuite(suiteId)]),
  );
  if (found[0].byteLength > MAX_RESULT_BYTES) return unverifiableEvidence();
  return found;
}

function verifiedResultSource(
  event: EventEnvelope,
  bytes: Uint8Array,
  suite: VerificationSuite | null,
): RepositorySupplementalSource {
  const payload = event.payload;
  const verificationId = String(payload.verificationId);
  if (verificationSha256(bytes) !== payload.resultContentHash) return unverifiableEvidence();
  let result: VerificationResult;
  try {
    result = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    ) as VerificationResult;
    // A result recorded under an earlier suite definition stays bound to its own suite hash;
    // a later change to the suite must not invalidate every earlier result. A suite this root
    // lacks is the same case: the result stays bound to the suite hash it recorded (ADR-0649).
    if (suite !== null && verificationSuiteHash(suite) === payload.suiteHash)
      validateVerificationResult(result, suite);
    else validateHistoricalVerificationResult(result);
  } catch {
    return unverifiableEvidence();
  }
  if (!Buffer.from(verificationResultBytes(result)).equals(Buffer.from(bytes)))
    return unverifiableEvidence();
  if (
    result.verificationId !== verificationId ||
    result.suiteId !== payload.suiteId ||
    result.suiteHash !== payload.suiteHash ||
    result.repositoryRevision !== payload.repositoryRevision ||
    result.status !== payload.status ||
    result.completedAt !== event.occurredAt ||
    JSON.stringify(
      result.commands
        .filter((command) => command.status !== "passed")
        .map((command) => command.commandId),
    ) !== JSON.stringify(payload.nonPassedCommandIds)
  )
    return unverifiableEvidence();
  return {
    path: `@verification/${verificationId}`,
    kind: "verification_result",
    classification: "ordinary",
    content: new TextDecoder().decode(bytes),
    origin: "verification_event_cas",
    unitKind: "verification",
    locator: `verification:${verificationId}`,
    title: `Verification ${result.suiteId}`,
    adapter: VERIFICATION_RESULT_SOURCE_ADAPTER,
  };
}
