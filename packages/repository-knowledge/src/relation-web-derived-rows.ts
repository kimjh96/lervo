// The answers kept beside the stored web, brought to it in the transaction that changes it: which
// paths a document governs (ADR-0552), what the link web finds (ADR-0551), and which amendments are
// not named back (ADR-0880). One refresh from a change looks at the changed documents and at those
// they decide; one of the whole web finds every answer again.
import type { DatabaseSync } from "node:sqlite";

import type { RecordRootsReading } from "./document-record-roots.js";
import {
  governedPathReach,
  updateEveryGovernedPath,
  updateGovernedPaths,
} from "./governing-store.js";
import {
  existingPaths,
  linkFindingsReach,
  updateEveryLinkFinding,
  updateLinkFindings,
  updateStoredLinks,
  type StoredLinksByPath,
} from "./link-web-store.js";
import {
  missingBacklinkReach,
  updateEveryMissingBacklink,
  updateMissingBacklinks,
} from "./missing-backlink-store.js";
import { storeDerivedBasis, type DerivedBasis } from "./relation-web-derived-basis.js";
import { relationAncestors } from "./relation-web-directories.js";
import { relationWebReadsDocument } from "./relation-web-documents.js";
import type { RelationWeb } from "./relation-web.js";

/** The record roots to go on with: those read, or else the last known ones with the reason. */
export const recordRootsAfter = (
  reading: RecordRootsReading,
  last: DerivedBasis | null,
): Pick<DerivedBasis, "recordRoots" | "recordRootsUnread"> =>
  "roots" in reading
    ? { recordRoots: reading.roots }
    : { recordRoots: last?.recordRoots ?? null, recordRootsUnread: reading.unread };

/** Finds every answer again from `web`, which the caller's transaction just stored. */
export function deriveFromWholeWeb(
  database: DatabaseSync,
  web: RelationWeb,
  input: {
    links: StoredLinksByPath;
    recordRoots: RecordRootsReading;
    /** What the stored answers were derived with before the web was stored. */
    last: DerivedBasis | null;
    builtAt: string;
  },
): void {
  const roots = recordRootsAfter(input.recordRoots, input.last);
  if (roots.recordRoots !== null) updateEveryGovernedPath(database, web, roots.recordRoots);
  updateStoredLinks(database, input.links);
  updateEveryLinkFinding(database, web, input.links);
  updateEveryMissingBacklink(database, web);
  storeDerivedBasis(database, { ...roots, wholeAt: input.builtAt });
}

/** What the documents at `paths` decide as they are stored now, and which paths exist. */
function reachOf(database: DatabaseSync, documents: readonly string[], paths: readonly string[]) {
  return {
    governed: governedPathReach(database, documents),
    links: linkFindingsReach(database, documents),
    backlinks: missingBacklinkReach(database, documents),
    existing: existingPaths(database, paths),
  };
}

/**
 * Runs `write`, which changes the rows of the stored web at `paths` and at no other path, and then
 * brings to it the answers that those paths decide. What they decided before counts as much as what they
 * decide now, so both are read.
 */
export function derivingFromChange(
  database: DatabaseSync,
  input: { paths: readonly string[]; links: StoredLinksByPath; basis: DerivedBasis },
  write: () => void,
): void {
  const documents = input.paths.filter(relationWebReadsDocument);
  const changed = new Set(documents);
  const places = [...new Set(input.paths.flatMap((path) => [path, ...relationAncestors(path)]))];
  const before = reachOf(database, documents, places);
  write();
  updateStoredLinks(
    database,
    new Map([...input.links].filter(([path]) => changed.has(path))),
    documents,
  );
  const after = reachOf(database, documents, places);
  const { recordRoots } = input.basis;
  if (recordRoots !== null)
    updateGovernedPaths(database, [...before.governed, ...after.governed], recordRoots);
  updateLinkFindings(
    database,
    [...before.links, ...after.links],
    places.filter((path) => before.existing.has(path) !== after.existing.has(path)),
  );
  updateMissingBacklinks(database, [...before.backlinks, ...after.backlinks]);
  storeDerivedBasis(database, input.basis);
}
