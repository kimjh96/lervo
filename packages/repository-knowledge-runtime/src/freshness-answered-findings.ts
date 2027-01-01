import {
  answeredQuestions,
  carriedFreshnessQuestions,
  documentFreshnessFindingAnswered,
  documentFreshnessQuestion,
  provenFreshnessAnswer,
  settledFreshnessAnswers,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessFindingV1,
  type DocumentFreshnessObservation,
} from "@lervo/repository-knowledge";

import { recordFreshnessAssessment } from "./freshness-assessment-record.js";
import type { FreshnessGenerationContext } from "./freshness-generation.js";

type Storage = FreshnessGenerationContext["storage"];

/** `closed`: the answer is kept again. `unproven`: nothing proves it any more, so it is no answer. */
type AnswerStanding = "closed" | "unproven" | "unread";

/**
 * ADR-1148: keeps again the answer a candidate was verified by, so that it closes `finding`. It goes
 * beside the document's kept answer when there is one for the same bytes, which stays the newest.
 */
async function keepAnswerAgain(
  storage: Storage,
  finding: DocumentFreshnessFindingV1,
  receiptHash: string,
): Promise<AnswerStanding> {
  const { documentPath, documentHash, findingDigest } = finding;
  let own: Awaited<ReturnType<typeof provenFreshnessAnswer>>;
  let kept: Awaited<ReturnType<typeof settledFreshnessAnswers>>;
  try {
    own = await provenFreshnessAnswer(storage, receiptHash);
    kept = await settledFreshnessAnswers(storage.paths.repositoryRoot);
  } catch {
    return "unread";
  }
  const question = documentFreshnessQuestion(finding);
  if (
    own === null ||
    question === undefined ||
    own.assessment.documentPath !== documentPath ||
    own.assessment.documentHash !== documentHash
  )
    return "unproven";
  const { assessment } =
    kept.find(
      (record) =>
        record.assessment.documentPath === documentPath &&
        record.assessment.documentHash === documentHash,
    ) ?? own;
  const carried = carriedFreshnessQuestions(assessment.dependency.question, [
    question,
    ...(assessment.answeredQuestions ?? []),
  ]);
  const next = { ...assessment, answeredQuestions: carried };
  // Past the bound of carried questions the oldest go, and what they answered is asked again.
  if (
    !documentFreshnessFindingAnswered(
      finding,
      answeredQuestions([{ receiptHash, assessment: next }], documentPath, documentHash),
    )
  )
    return "unproven";
  // The event of one receipt always names the same finding, whichever one is closed by it now.
  const named = [assessment.dependency.question, ...carried].find(
    (answered) => answered?.findingDigest !== undefined,
  );
  const recorded = await recordFreshnessAssessment({
    storage,
    findingDigest: named?.findingDigest ?? findingDigest,
    assessment: next,
  });
  return recorded === null ? "unread" : "closed";
}

/**
 * ADR-1148: an open finding whose candidate was already verified as needing no change is neither
 * asked, because admission asks no settled finding again, nor closed, because the kept answer that
 * would close it is gone. It is closed here from the candidate's own receipt, without a provider
 * call. A candidate whose receipt proves nothing answers nothing, so its finding may be asked again.
 */
export async function closeAnsweredFindings(input: {
  storage: Storage;
  observation: DocumentFreshnessObservation;
  candidates: readonly DocumentFreshnessCandidateV1[];
}): Promise<{
  /** The observation without the findings that were closed. */
  observation: DocumentFreshnessObservation;
  /** The candidates whose answer still counts, for admission. */
  answering: DocumentFreshnessCandidateV1[];
  closed: number;
}> {
  const { storage, observation } = input;
  const closed = new Set<string>();
  const unproven = new Set<string>();
  let unread = false;
  // While the kept answers cannot be read, whether one is gone is unknown.
  const findings =
    observation.suspicionQueue?.answers === "own_answers_unreadable" ? [] : observation.findings;
  for (const finding of findings) {
    const answers = input.candidates.filter(
      (candidate) =>
        candidate.findingDigest === finding.findingDigest &&
        candidate.state === "verified" &&
        candidate.operation === "no_change_needed",
    );
    for (const { candidateId, assessmentReceiptHash } of answers) {
      const standing =
        assessmentReceiptHash === undefined
          ? "unproven"
          : await keepAnswerAgain(storage, finding, assessmentReceiptHash);
      if (standing === "unproven") unproven.add(candidateId);
      if (standing === "unread") unread = true;
      if (standing !== "closed") continue;
      closed.add(finding.findingDigest);
      break;
    }
  }
  const queue = observation.suspicionQueue;
  return {
    observation: {
      ...observation,
      findings: observation.findings.filter(({ findingDigest }) => !closed.has(findingDigest)),
      ...(unread && queue !== null
        ? {
            suspicionQueue: { ...queue, answers: "own_answers_unreadable" as const },
            complete: false,
          }
        : {}),
    },
    answering: input.candidates.filter(({ candidateId }) => !unproven.has(candidateId)),
    closed: closed.size,
  };
}
