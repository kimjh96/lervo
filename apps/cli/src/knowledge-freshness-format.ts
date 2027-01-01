import { messageText } from "@lervo/message-catalog";
import { inOneOrder } from "@lervo/name-order-contract";
import {
  documentFreshnessUndoCommand,
  type DocumentFreshnessCandidateV1,
} from "@lervo/repository-knowledge";
import type {
  DocumentFreshnessStatusReport,
  HeldFreshnessCandidate,
} from "@lervo/repository-knowledge-runtime";

import { documentFreshnessRetryText } from "./document-freshness-retry-text.js";

type AgentAnswers = NonNullable<
  NonNullable<DocumentFreshnessStatusReport["suspicionQueue"]>["answers"]
>;

/** ADR-1064: what the last cycle made of the answers it had: the code, what it means, and what follows. */
const AGENT_ANSWERS_TEXT: Record<AgentAnswers, string> = {
  read: "agents' answers read",
  agent_store_unreadable:
    "agents' answers agent_store_unreadable (Lervo could not read what agents confirmed in the checkout, so it may ask again; the next cycle reads it again)",
  own_answers_unreadable:
    "agents' answers own_answers_unreadable (Lervo could not read what it answered itself, so it may ask again; the next cycle reads it again)",
  undecided:
    "agents' answers undecided (Lervo could not learn from Git what the confirmed paths hold, so every question stays; the next cycle asks Git again)",
  not_kept:
    "agents' answers not_kept (Lervo could not save which questions are answered; the next cycle decides them again)",
};

type CodeNames = NonNullable<DocumentFreshnessStatusReport["codeNames"]>;

/** ADR-1066, ADR-1094: what the check for removed code names and paths could not say, never as a passed check. */
const CODE_NAMES_TEXT = {
  notObserved: "removed code names and paths: not observed in the last cycle",
  unavailable: (names: Extract<CodeNames, { status: "unavailable" }>) =>
    `removed code names and paths: ${names.reasonCode} · Lervo could not check which documents name removed code or paths, so their number is unknown (${names.detail}) · it checks again after the next change or the next day`,
  checked: (names: Exclude<CodeNames, { status: "unavailable" }>) =>
    `removed code names and paths: documents not dated yet ${names.waitingDocuments} · names without a dated line ${names.undatedNames}`,
} as const;

function counts(record: Record<string, number>): string {
  const entries = Object.entries(record).sort(([left], [right]) => inOneOrder(left, right));
  return entries.length === 0
    ? "none"
    : entries.map(([key, value]) => `${key} ${value}`).join(", ");
}

/** ADR-1070: why evidence was not whole, counted by reason. */
const EVIDENCE_GAPS_TEXT = (gaps: Record<string, number>) => `evidence gaps: ${counts(gaps)}`;

/** How many of those documents the text form names; the JSON form names all of them. */
const UNJUDGED_NAMES_SHOWN = 8;

type UnjudgedNames = NonNullable<DocumentFreshnessStatusReport["unjudgedNames"]>;

/** ADR-1070: the documents freshness leaves out for their names, with what makes them judged. */
const UNJUDGED_NAMES_TEXT = {
  unavailable: (names: Extract<UnjudgedNames, { status: "unavailable" }>) =>
    `documents not judged for their names: ${names.reasonCode} · Lervo could not list the documents of the current commit, so their number is unknown (${names.detail}) · fix what Git reports, then run lervo knowledge freshness status again`,
  listed: (paths: readonly string[]) => {
    const more = paths.length - UNJUDGED_NAMES_SHOWN;
    return `documents not judged for their names: ${paths.length} · ${paths.slice(0, UNJUDGED_NAMES_SHOWN).join(", ")}${more > 0 ? `, and ${more} more (--json names them)` : ""} · the name or folder of each marks a possible secret, a private or security note, a log, or a file that an agent tool keeps for itself, so Lervo sends none of its text and never says that it is outdated · rename or move a document that is none of these, and check one whose name must stay yourself`;
  },
} as const;

function unjudgedNameLines(names: DocumentFreshnessStatusReport["unjudgedNames"]): string[] {
  if (names === undefined) return [];
  if (names.status === "unavailable") return [UNJUDGED_NAMES_TEXT.unavailable(names)];
  return names.paths.length === 0 ? [] : [UNJUDGED_NAMES_TEXT.listed(names.paths)];
}

/** ADR-0716 section 6: the summary set with each document's margin; 0 means one link from leaving. */
function summarySetLines(summary: DocumentFreshnessStatusReport["summarySet"]): string[] {
  if (summary === undefined) return [];
  if (summary === null) return ["summary set: unknown (the relation web could not be read)"];
  const listed = summary.documents
    .map((item) => `${item.documentPath} ${item.areas} areas (+${item.margin})`)
    .join(", ");
  return [`summary set (${summary.minimumAreas} areas): ${listed === "" ? "none" : listed}`];
}

/** Which dropped changes no later check covers; nothing to add to none or to an unknown count. */
function droppedResidentNote(
  queue: NonNullable<DocumentFreshnessStatusReport["suspicionQueue"]>,
): string {
  if (queue.droppedUncheckedCount === 0 || queue.droppedUncheckedCount === null) return "";
  // A cycle state an older version wrote has no such count.
  const resident = queue.droppedResidentUncheckedCount ?? "unknown";
  return ` (${resident} of them ranges of the resident)`;
}

/** ADR-0940: how many open suspicions the dropped sets took with them. */
function droppedOpenNote(
  queue: NonNullable<DocumentFreshnessStatusReport["suspicionQueue"]>,
): string {
  if (queue.droppedSetCount === 0 || queue.droppedSetCount === null) return "";
  // A cycle state an older version wrote has no such count.
  return ` (${queue.droppedOpenSuspicionCount ?? "unknown"} open suspicions lost with them)`;
}

/**
 * ADR-0716: what the suspicion queue could not keep complete, said where the owner and agents
 * look, never as a passed check. Nothing here asks the owner to act.
 */
function suspicionQueueLines(queue: DocumentFreshnessStatusReport["suspicionQueue"]): string[] {
  if (queue === undefined) return [];
  if (queue === null) return ["suspicion queue: not observed in the last cycle"];
  const resident = queue.resident;
  const parts = [
    `resident ${resident.status}${resident.status === "unchecked" ? ` (${resident.reasonCode}${resident.failedStep === undefined ? "" : ` at ${resident.failedStep}`})` : ""}`,
    `unchecked changes ${queue.uncheckedCount ?? "unknown"}`,
    `unchecked changes dropped ${queue.droppedUncheckedCount ?? "unknown"}${droppedResidentNote(queue)}`,
    `sets dropped ${queue.droppedSetCount ?? "unknown"}${droppedOpenNote(queue)}`,
    ...(queue.answers === undefined ? [] : [AGENT_ANSWERS_TEXT[queue.answers]]),
  ];
  return [`suspicion queue: ${parts.join(" · ")}`];
}

/** When a turn last checked the documents: a check that waits is said, not read as a passed one. */
function checkLines(check: DocumentFreshnessStatusReport["check"]): string[] {
  if (check === undefined) return [];
  if (check.status !== "read")
    return [
      check.status === "unreadable"
        ? messageText("freshness.check.unreadable", {})
        : messageText("freshness.check.notRecorded", {}),
    ];
  return [
    messageText("freshness.check.turn", {
      ran: check.lastRanAt === null ? "unrecorded" : "recorded",
      lastRanAt: check.lastRanAt ?? "",
      turn: check.waitingSince === null ? "taken" : "waiting",
      waitingSince: check.waitingSince ?? "",
    }),
  ];
}

/** Nothing is said while no write stopped part-way. */
function viewRecoveryLines(recoveries: DocumentFreshnessStatusReport["viewRecoveries"]): string[] {
  if (recoveries === undefined || recoveries.status === "none") return [];
  if (recoveries.status === "unreadable") {
    const { code, path } = recoveries;
    return [messageText("freshness.status.viewRecoveriesUnreadable", { code, path })];
  }
  const { settled, reset, last } = recoveries.recoveries;
  return [
    messageText("freshness.status.viewRecoveries", {
      settled,
      reset,
      at: last.at,
      reason: last.reason ?? "none",
    }),
  ];
}

/** ADR-1181: a fix applied in the view is not in the repository until a commit takes it. */
function fixLines(status: DocumentFreshnessStatusReport): string[] {
  const { fixes, proposalReview: read } = status;
  if (fixes === undefined) return [];
  const places = fixes.status === "read" ? fixes : null;
  const line = messageText("freshness.status.fixes", {
    status: fixes.status,
    inView: fixes.inView,
    onBaseBranch: places?.onBaseBranch ?? 0,
    waiting: places?.waiting ?? 0,
    overtaken: places?.overtaken ?? 0,
    declined: places?.declined ?? 0,
    ended: places?.ended ?? 0,
    unknown: places?.unknown ?? 0,
    code: fixes.status === "unread" ? fixes.code : "",
  });
  if (read === undefined || read.status === "none") return [line];
  if (read.status === "unreadable")
    return [line, messageText("freshness.status.proposalReviewUnreadable", { code: read.code })];
  const { at, ended, carried, failed, failureCode } = read.review;
  return [
    line,
    messageText("freshness.status.proposalReview", {
      at,
      ended,
      carried,
      failed,
      code: failureCode ?? "",
    }),
  ];
}

function codeNameLines(names: DocumentFreshnessStatusReport["codeNames"]): string[] {
  if (names === undefined) return [];
  if (names === null) return [CODE_NAMES_TEXT.notObserved];
  return [
    names.status === "unavailable"
      ? CODE_NAMES_TEXT.unavailable(names)
      : CODE_NAMES_TEXT.checked(names),
  ];
}

/** ADR-1152: how far history was read for the absent paths documents name, and who waits for it. */
function pathHistoryLines(history: DocumentFreshnessStatusReport["pathHistory"]): string[] {
  if (history === undefined) return [];
  if (history === null) return [messageText("freshness.pathHistory.notObserved", {})];
  const unavailable = history.status === "unavailable" ? history : null;
  return [
    messageText("freshness.pathHistory.state", {
      status: history.status,
      waiting: history.waitingDocuments,
      code: unavailable?.reasonCode ?? "",
      detail: unavailable?.detail ?? "",
    }),
  ];
}

export function formatDocumentFreshnessStatus(status: DocumentFreshnessStatusReport): string {
  return [
    messageText("freshness.status.summary", {
      state: status.enabled ? "enabled" : "disabled",
      stale: status.summary.staleCount,
      held: status.summary.awaitingReviewCount,
      debt: status.lastCycleAt === null ? "unobserved" : "observed",
      debts: status.debt?.length ?? 0,
      hold: status.zeroSuccessHold ? "held" : "none",
      until: status.zeroSuccessHold?.until ?? "",
    }),
    ...fixLines(status),
    messageText("freshness.status.byState", { counts: counts(status.counts.byState) }),
    `candidates by priority: ${counts(status.counts.byPriority)}`,
    ...(status.technicalRecovery === undefined
      ? []
      : [
          `evidence recovery: pending ${status.technicalRecovery.pending} · exhausted ${status.technicalRecovery.exhausted} · ${counts(status.technicalRecovery.reasonCounts)}`,
          ...(Object.keys(status.technicalRecovery.gapCounts).length === 0
            ? []
            : [EVIDENCE_GAPS_TEXT(status.technicalRecovery.gapCounts)]),
          ...(status.technicalRecovery.narrowed
            ? [
                messageText("freshness.status.narrowed", {
                  count: status.technicalRecovery.narrowed,
                }),
              ]
            : []),
        ]),
    ...(status.listedFolderAnswers
      ? [messageText("freshness.status.listed", { count: status.listedFolderAnswers })]
      : []),
    ...checkLines(status.check),
    ...suspicionQueueLines(status.suspicionQueue),
    ...viewRecoveryLines(status.viewRecoveries),
    ...codeNameLines(status.codeNames),
    ...pathHistoryLines(status.pathHistory),
    ...unjudgedNameLines(status.unjudgedNames),
    ...summarySetLines(status.summarySet),
    `budget ${status.budget.day || "today"}: ${status.budget.tokensUsed} of ${status.budget.maximumTokensPerDay} tokens · attempts ${status.budget.attempts} · verified ${status.budget.verified}`,
    status.oldestOpen === null
      ? "oldest open candidate: none"
      : `oldest open candidate: ${status.oldestOpen.candidateId} ${status.oldestOpen.documentPath} · ${status.oldestOpen.ageSeconds}s`,
    `holds: ${status.holds.length === 0 ? "none" : status.holds.map((hold) => `${hold.documentPath} until ${hold.until} (${hold.reason})`).join("; ")}`,
    ...(status.debt ?? []).map(
      (debt) =>
        `Lervo debt ${debt.documentPath} · ${debt.reason} since ${debt.since} · attempts ${debt.attempts} · retry ${debt.retryAt}`,
    ),
    ...status.recentApplies.map((apply) =>
      messageText("freshness.status.appliedInView", {
        candidateId: apply.candidateId,
        path: apply.documentPath,
        seconds: apply.timeToFreshSeconds,
      }),
    ),
    "",
  ].join("\n");
}

function classes(candidate: DocumentFreshnessCandidateV1): string {
  if (candidate.operation !== "edit") return candidate.operation;
  return [...new Set(candidate.hunks.map((hunk) => hunk.changeClass))].sort().join(",");
}

export function formatDocumentFreshnessReview(
  candidates: readonly HeldFreshnessCandidate[],
): string {
  if (candidates.length === 0) return "Document freshness review: Lervo holds no candidate.\n";
  return `${[
    `Document freshness review: Lervo holds ${candidates.length} ${candidates.length === 1 ? "candidate" : "candidates"} (inspection only; no owner action)`,
    ...candidates.map((candidate) => {
      const retry = documentFreshnessRetryText(candidate);
      return `  ${candidate.state} ${candidate.candidateId} ${candidate.documentPath} · ${candidate.priorityClass} · ${classes(candidate)} · hunks pending ${candidate.pendingHunkIds.length}${heldCrossCheck(candidate)}${retry === null ? "" : ` · Lervo retries at ${retry}`}`;
    }),
  ].join("\n")}\n`;
}

function heldCrossCheck(candidate: DocumentFreshnessCandidateV1): string {
  const review = candidate.crossCheckReview;
  if (review?.status === "pending") return " · cross-check pending";
  return review?.unavailableReason == null
    ? ""
    : ` · cross-check unavailable (${review.unavailableReason})`;
}

function crossCheckSummary(candidate: DocumentFreshnessCandidateV1): string {
  const review = candidate.crossCheckReview;
  if (review === undefined) return candidate.crossCheck;
  if (review.status === "pending") return "pending";
  const rounds = candidate.crossCheckRounds?.length ?? 0;
  return [
    candidate.crossCheck,
    ...(rounds === 0 ? [] : [`earlier agreeing rounds ${rounds}`]),
    ...(review.unavailableReason === null ? [] : [`reason ${review.unavailableReason}`]),
    ...(review.reviewerProvider === null ? [] : [`reviewer ${review.reviewerProvider}`]),
    ...(review.runId === null ? [] : [`run ${review.runId}`]),
  ].join(" · ");
}

/** What the independent checks did not accept, each in the reviewer's words (ADR-1119). */
function disagreementLines(candidate: DocumentFreshnessCandidateV1): string[] {
  return [
    ...(candidate.reviewDisagreement === undefined
      ? []
      : [messageText("freshness.review.disagreed", { reason: candidate.reviewDisagreement })]),
    ...(candidate.crossCheckReview?.verdicts ?? [])
      .filter((verdict) => verdict.verdict === "disagree")
      .map((verdict) =>
        messageText("freshness.review.hunkDisagreed", {
          hunk: verdict.hunkId,
          reason: verdict.reason,
        }),
      ),
  ];
}

export function formatDocumentFreshnessCandidate(
  candidate: DocumentFreshnessCandidateV1,
  diff: string,
): string {
  return [
    `Freshness candidate ${candidate.candidateId} · ${candidate.state} · ${candidate.documentPath}`,
    `operation ${candidate.operation} · priority ${candidate.priorityClass} · cross-check ${crossCheckSummary(candidate)}`,
    ...candidate.checks.map((check) => `  check ${check.code}: ${check.status} (${check.detail})`),
    ...(candidate.explanation === null ? [] : [`explanation: ${candidate.explanation}`]),
    ...disagreementLines(candidate),
    diff,
    candidate.state === "applied" || candidate.state === "partially_applied"
      ? `Undo: ${documentFreshnessUndoCommand(candidate.candidateId)}`
      : "Lervo applies this candidate itself once the cross-check agrees; nothing waits for the owner.",
    "",
  ].join("\n");
}
