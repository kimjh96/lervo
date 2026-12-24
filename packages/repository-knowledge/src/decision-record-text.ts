import { parseDocumentHeader } from "./document-header-grammar.js";
import { relationContentHash } from "./relation-web-extraction.js";

/**
 * ADR-0930: what identifies the decision a record states, apart from the header lines that change
 * while the decision does not. Marking an older record as amended, adding the line that names it
 * back, accepting a proposed record, or renumbering it at a merge keeps the same decision, so none
 * of them asks for a new comparison.
 */
const headingPattern = /^\s{0,3}#{2,6}\s/u;
const keyLinePattern = /^\s{0,8}(?:[-*]\s+)?(?:\*\*)?[A-Z][A-Za-z ]{0,40}(?:\*\*)?\s*:/u;
const continuationPattern = /^(?:\s+\S|\s{0,8}[-*]\s+)/u;

/** The hash of a record's text without its header key lines and its own ADR number. */
export function decisionTextHash(content: string, adr: string | null): string {
  const kept: string[] = [];
  let header = true;
  let key = false;
  for (const line of content.replace(/^\uFEFF/u, "").split(/\r?\n/u)) {
    if (headingPattern.test(line)) header = false;
    if (header) {
      key = keyLinePattern.test(line) || (key && continuationPattern.test(line));
      if (key) continue;
    }
    if (line.trim() !== "") kept.push(line.trimEnd());
  }
  const text = kept.join("\n");
  return relationContentHash(
    adr === null ? text : text.replace(new RegExp(`\\bADR-0*${Number(adr)}\\b`, "gu"), "ADR-self"),
  );
}

export interface DecisionRecordIdentity {
  path: string;
  adr: string | null;
  content: string;
}

function names(
  from: DecisionRecordIdentity,
  to: DecisionRecordIdentity,
  direction: "outgoing" | "incoming",
): boolean {
  return parseDocumentHeader({ path: from.path, content: from.content }).targets.some(
    ({ relation, direction: found, target }) =>
      found === direction &&
      (relation === "amends" || relation === "supersedes" || relation === "supersedes_part") &&
      (target.kind === "path"
        ? target.path === to.path
        : to.adr !== null && target.number.padStart(4, "0") === to.adr),
  );
}

/** Whether either record's header says that the new one changes the older one. */
export function decisionChangeDeclared(
  newRecord: DecisionRecordIdentity,
  olderRecord: DecisionRecordIdentity,
): boolean {
  return names(newRecord, olderRecord, "outgoing") || names(olderRecord, newRecord, "incoming");
}
