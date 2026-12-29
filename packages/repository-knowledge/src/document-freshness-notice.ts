import {
  documentFreshnessSuspicionActionable,
  type DocumentFreshnessSuspicion,
  type DocumentFreshnessSuspicionEvidence,
} from "./document-freshness-suspicion.js";

/**
 * ADR-0716 notices the agent reads in its command output or `Stop` reason. They name documents,
 * lines, and targets, never document text, and never ask the owner to act.
 */
export const MAXIMUM_NOTICE_DOCUMENTS = 8;

function named(node: string): string {
  const index = node.indexOf(":");
  return index < 0 ? node : node.slice(index + 1);
}

/** One reason as a clause after the document's location; `subject` is "this commit" or similar. */
export function documentFreshnessReasonText(
  reason: DocumentFreshnessSuspicionEvidence,
  subject: string,
): string {
  const target = named(reason.target);
  const via = reason.via ?? "";
  switch (reason.reason) {
    case "path_changed":
      return `names ${target}, which ${subject} changes`;
    case "path_removed":
      return `names ${target}, which ${subject} removes`;
    case "moved_target":
      return `names ${target}, which ${subject} moves to ${via}`;
    case "package_removed":
      return `names ${target}, whose directory ${subject} removes`;
    case "command_removed":
      return `names ${target}, which ${subject} removes from the CLI`;
    case "target_superseded":
      return `names ${target}, which ${via} supersedes`;
    case "superseded_in_part":
      return `is superseded in part by ${target}`;
    case "amended":
      return `is amended by ${target}`;
    case "target_amended":
      return `names ${target}, which ${via} amends`;
    case "linked_document_suspect":
      return `links ${target}, which ${subject} makes suspect`;
    case "linked_summary_changed":
      return `links the summary ${target}, which ${subject} changes`;
  }
}

function location(
  suspicion: DocumentFreshnessSuspicion,
  reason: DocumentFreshnessSuspicionEvidence,
) {
  return reason.line > 0 ? `${suspicion.documentPath}:${reason.line}` : suspicion.documentPath;
}

/**
 * The notice for actionable suspicions, summary documents first, at most eight listed and the rest
 * counted. Null when nothing is actionable; `target_amended` alone never makes a notice.
 */
export function documentFreshnessNotice(
  suspicions: readonly DocumentFreshnessSuspicion[],
  subject: string,
): string | null {
  const actionable = suspicions
    .filter(documentFreshnessSuspicionActionable)
    .sort(
      (left, right) =>
        Number(right.summary) - Number(left.summary) ||
        (left.documentPath < right.documentPath ? -1 : 1),
    );
  if (actionable.length === 0) return null;
  const count = actionable.length;
  const lines = [
    `Lervo: ${subject} changes what ${count} living document${count === 1 ? "" : "s"} name${count === 1 ? "s" : ""}. Update them in this work, or confirm each still holds.`,
  ];
  for (const suspicion of actionable.slice(0, MAXIMUM_NOTICE_DOCUMENTS)) {
    const reason =
      suspicion.reasons.find((item) => item.reason !== "target_amended") ?? suspicion.reasons[0]!;
    lines.push(`  ${location(suspicion, reason)}  ${documentFreshnessReasonText(reason, subject)}`);
  }
  const more = count - MAXIMUM_NOTICE_DOCUMENTS;
  if (more > 0) lines.push(`  and ${more} more`);
  lines.push("  lervo knowledge freshness confirm <path>  ·  lervo knowledge freshness suspects");
  return lines.join("\n");
}

const UNLINKED_WAYS_OUT =
  "Link each from the document its reader starts at, retire it, or keep why it stands alone: lervo knowledge unlinked alone <path> --reason <text>.";

/** Splits documents into those a notice of unlinked ones lists by name and those it only counts. */
export const splitByUnlinkedNotice = <T>(
  documents: readonly T[],
): { listed: T[]; counted: T[] } => ({
  listed: documents.slice(0, MAXIMUM_NOTICE_DOCUMENTS),
  counted: documents.slice(MAXIMUM_NOTICE_DOCUMENTS),
});

/** ADR-1088: `lead` says whose documents they are; at most eight are listed and the rest counted. */
function unlinkedNotice(paths: readonly string[], lead: (count: string) => string): string | null {
  if (paths.length === 0) return null;
  const { listed, counted } = splitByUnlinkedNotice(paths);
  return [
    `Lervo: ${lead(`${paths.length} document${paths.length === 1 ? "" : "s"}`)}. ${UNLINKED_WAYS_OUT}`,
    ...listed.map((path) => `  ${path}`),
    ...(counted.length > 0 ? [`  and ${counted.length} more`] : []),
  ].join("\n");
}

/** ADR-1088: the notice of the turn that left documents unlinked; null when it left none. */
export const documentUnlinkedNotice = (paths: readonly string[]): string | null =>
  unlinkedNotice(
    paths,
    (count) => `no other document links ${count} that this turn wrote or took a link from`,
  );

/** ADR-1108: the notice about documents that were unlinked before the turn; null when none is asked. */
export const documentUnlinkedBacklogNotice = (paths: readonly string[]): string | null =>
  unlinkedNotice(
    paths,
    (count) =>
      `no other document links ${count} from before this turn, and nobody else is asked today`,
  );

/** ADR-1108: the question about older unlinked documents could not be made; the next turn may. */
export const documentUnlinkedBacklogUnaskedNotice = (failure: string): string =>
  `Lervo: unlinked_backlog_not_asked: Lervo could not look for documents that were unlinked before this turn (${failure}). A later turn is asked.`;

/**
 * ADR-1088: the notice of the session's next turn; null when its last one left none to tell. A
 * document of a checkout the turn is not in now names that one's root.
 */
export const documentStillUnlinkedNotice = (
  documents: readonly { path: string; elsewhere: string | null }[],
): string | null =>
  unlinkedNotice(
    documents.map(({ path, elsewhere }) =>
      elsewhere === null ? path : `${path} (in ${elsewhere})`,
    ),
    (count) => `when it last looked, no other document linked ${count} of your last turn`,
  );

/** ADR-0716 section 6: what the last turn left open could not be read, so it is unknown, not none. */
export const documentFreshnessTurnDeltaUnreadNotice = (failure: string): string =>
  `Lervo: freshness_turn_delta_unread: Lervo could not read which documents your last turn left open (${failure}). Each prompt tries again; damaged state is set aside when a turn end next records something.`;

/** ADR-1088: a second look that failed and could not be recorded as unchecked either. */
export const documentUnlinkedUnrecordedNotice = (failure: string): string =>
  `unlinked_look_not_recorded: Lervo could not look for unlinked documents at the end of this turn, nor record that: ${failure}`;

/** ADR-0716 section 6: one line for a check that could not finish; it claims nothing passed. */
export function documentFreshnessUncheckedNotice(subject: string, reasonCode: string): string {
  return `Lervo could not check documents for ${subject} (${reasonCode}); the turn end, else the resident, checks it.`;
}

/** Stands before the notice of a check that ran before its command staged anything. */
export const DOCUMENT_FRESHNESS_ANY_CHANGE_CHECKED =
  "Lervo checked every change this command may commit, staged or not.";

/** Follows a merge's notice when Git did not say, for `code`, what it merged by itself. */
export const documentFreshnessUnreadMergeNotice = (code: string): string =>
  `${code}: Lervo could not read what Git merged by itself, so documents you updated in this merge may be listed too. Confirm each of those that still holds.`;

interface SummaryDocument {
  documentPath: string;
  areas: number;
}

/** ADR-0716 section 6: one line for a document the change moved into the summary set. */
export function documentFreshnessSummaryEntryText(item: SummaryDocument): string {
  return `Lervo: ${item.documentPath} enters the summary set (${item.areas} areas).`;
}

/** ADR-0716 section 6: one line for a document the change moved out of the summary set. */
export function documentFreshnessSummaryExitText(item: SummaryDocument, needed: number): string {
  return `Lervo: ${item.documentPath} leaves the summary set (${item.areas} areas, needs ${needed}).`;
}
