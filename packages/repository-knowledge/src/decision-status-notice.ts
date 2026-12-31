import { inOneOrder } from "@lervo/name-order-contract";

import type { DecisionRecordIdentity } from "./decision-record-text.js";
import { documentHeaderStatus, documentHeaderStatusNote } from "./document-header-grammar.js";

/** Entries that one message shows; the rest are counted. */
const SHOWN_RECORDS = 3;

/** What a branch adds beyond the default branch, as far as it can implement a decision. */
export interface DecisionLandingChange {
  /** Every path it adds or modifies. */
  paths: ReadonlySet<string>;
  /** Those that are not documents. */
  code: ReadonlySet<string>;
  /** Each ADR number a line it adds to `code` cites, with the first path that does. */
  cited: ReadonlyMap<string, string>;
}

/** A record that says `proposed` although the change carries code for it. */
export interface DecisionLeftProposed {
  path: string;
  /** The code path that connects the two, and which of them names the other. */
  code: string;
  by: "code_cites_record" | "record_names_code";
}

/**
 * ADR-0995: the proposed records whose code the change carries, while they do not say what is
 * missing. Code belongs to a record when a line the change adds cites its number, or when the
 * change also edits the record and the record names a code path the change edits.
 */
export function decisionsLeftProposed(
  records: readonly DecisionRecordIdentity[],
  change: DecisionLandingChange,
): DecisionLeftProposed[] {
  const left = records.flatMap(({ path, adr, content }): DecisionLeftProposed[] => {
    if (adr === null || documentHeaderStatus(content) !== "proposed") return [];
    if (documentHeaderStatusNote(content) !== null) return [];
    const citing = change.cited.get(adr);
    if (citing !== undefined) return [{ path, code: citing, by: "code_cites_record" }];
    if (!change.paths.has(path)) return [];
    const named = [...change.code].find((code) => content.includes(code));
    return named === undefined ? [] : [{ path, code: named, by: "record_names_code" }];
  });
  return left.sort((one, other) => inOneOrder(one.path, other.path));
}

/** The words an agent reads about them, or null without one. */
export function decisionsLeftProposedText(left: readonly DecisionLeftProposed[]): string | null {
  if (left.length === 0) return null;
  const more = left.length - SHOWN_RECORDS;
  return [
    "This branch carries code for decision records that still say `proposed` [decision_left_proposed]. A proposed record declares nothing, so readers and the records it changes miss what the code does:",
    ...left
      .slice(0, SHOWN_RECORDS)
      .map(({ path, code, by }) =>
        by === "code_cites_record"
          ? `- ${path}: ${code} cites it.`
          : `- ${path}: it names ${code}, which this branch changes.`,
      ),
    ...(more > 0 ? [`- and ${more} more.`] : []),
    "When this branch implements the whole decision, set its header line to `Status: accepted`. Otherwise say on that line what is missing, such as `Status: proposed (step 2 is not built)`.",
  ].join("\n");
}
