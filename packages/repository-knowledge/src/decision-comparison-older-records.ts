import { inOneOrder } from "@lervo/name-order-contract";

import { decisionDifferenceStands, decisionRecordAt } from "./decision-comparison-notice.js";
import type { DecisionComparisonStore } from "./decision-comparison-store.js";
import type { DecisionRecordIdentity } from "./decision-record-text.js";
import { parseDocumentHeader } from "./document-header-grammar.js";
import type { ReverseHeaderDeclaration } from "./document-reverse-headers.js";
import type { RelationDocument } from "./relation-web-model.js";
import { relationNodeDocument, type RelationWeb } from "./relation-web.js";

const changeKinds = new Set(["amends", "supersedes", "supersedes_part"]);

/** Whether a header line in either record, as the web read it, says the newer changes the older. */
export function decisionChangeInWeb(web: RelationWeb, newer: string, older: string): boolean {
  return [newer, older].some((path) =>
    web.documents
      .get(path)
      ?.edges.some(
        (edge) =>
          changeKinds.has(edge.kind) &&
          relationNodeDocument(web, edge.from) === newer &&
          relationNodeDocument(web, edge.to) === older,
      ),
  );
}

/**
 * The records a decision is compared with, newest first: every current decision record but itself
 * whose change it does not already declare. A record already in the web is compared only with the
 * ones numbered below it, so one pair is asked about once; one not merged yet takes its number at
 * the merge, so it is compared with all of them. `merged` tells which records of the web are merged.
 */
export function olderDecisionRecords(
  web: RelationWeb,
  path: string,
  merged: (path: string) => boolean,
): RelationDocument[] {
  const own = merged(path) ? (web.documents.get(path)?.adr ?? null) : null;
  return [...web.documents.values()]
    .filter(
      (document) =>
        document.adr !== null &&
        !document.historical &&
        document.path !== path &&
        merged(document.path) &&
        (own === null || Number(document.adr) < Number(own)) &&
        !decisionChangeInWeb(web, path, document.path),
    )
    .sort(
      (left, right) => Number(right.adr) - Number(left.adr) || inOneOrder(left.path, right.path),
    );
}

/** Of `older`, the paths the decision links under `Related:`; its author saw a connection there. */
export function relatedDecisionRecords(
  decision: DecisionRecordIdentity,
  older: readonly RelationDocument[],
): string[] {
  const related = parseDocumentHeader(decision)
    .targets.filter(({ relation }) => relation === "related")
    .map(({ target }) => target);
  return older
    .filter((document) =>
      related.some((target) =>
        target.kind === "path"
          ? target.path === document.path
          : target.number.padStart(4, "0") === document.adr,
      ),
    )
    .map((document) => document.path);
}

/**
 * ADR-0930: the lines that name back a merged decision which changed an older record without
 * saying so, by older record. Only an accepted decision writes one; the pair of a proposed record
 * stays listed until the record is accepted. `read` gives the bytes the lines would join, so a
 * statement either record no longer makes writes nothing.
 */
export function comparedReverseHeaders(input: {
  store: DecisionComparisonStore;
  web: RelationWeb;
  read: (path: string) => string | null;
}): Map<string, ReverseHeaderDeclaration[]> {
  const { store, web, read } = input;
  const differing = store.pairsIn("differs");
  const lines = new Map<string, ReverseHeaderDeclaration[]>();
  if (differing.length === 0) return lines;
  const paths = new Map(
    [...store.decisionHashes()].map(([path, { decisionHash }]) => [decisionHash, path]),
  );
  const kept = store.kept();
  for (const pair of differing) {
    const by = paths.get(pair.record);
    const newer = by === undefined ? undefined : web.documents.get(by);
    const older = web.documents.get(pair.older);
    if (by === undefined || newer?.adr == null || newer.historical || newer.status === "proposed")
      continue;
    if (older === undefined || older.historical || decisionChangeInWeb(web, by, pair.older))
      continue;
    const newRecord = decisionRecordAt(by, read);
    const olderRecord = decisionRecordAt(pair.older, read);
    if (newRecord === null || olderRecord === null) continue;
    if (!decisionDifferenceStands({ pair, newRecord, olderRecord, kept })) continue;
    const declaration: ReverseHeaderDeclaration = { kind: "amended", by, adr: newer.adr };
    lines.set(pair.older, [...(lines.get(pair.older) ?? []), declaration]);
  }
  return lines;
}
