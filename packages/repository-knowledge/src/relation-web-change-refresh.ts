// Refreshes the stored relation web from what changed since it was written, and reads back only the
// part a change is judged on. Its cost follows the change; Git still looks at every file once.
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { readRecordRoots } from "./document-record-roots.js";
import { canonicalJson } from "./integrity.js";
import { archiveScopes } from "./historical-documents.js";
import { storedLinks } from "./link-web-store.js";
import {
  MAXIMUM_CHANGED_PATHS,
  relationLayoutDigest,
  relationWebChangeBasis,
  storedChangeBasis,
  updateStoredBuild,
  type StoredChangeBasis,
} from "./relation-web-change-basis.js";
import {
  relationLineage,
  relationPackageDirectory,
  relationPackageManifest,
  relationWebTaxonomy,
  relationWorkspacePackages,
} from "./relation-web-checkout.js";
import { storedDerivedBasis, type DerivedBasis } from "./relation-web-derived-basis.js";
import { derivingFromChange, recordRootsAfter } from "./relation-web-derived-rows.js";
import { readRelationDocuments, relationWebReadsDocument } from "./relation-web-documents.js";
import {
  checkoutMoved,
  readCheckoutDifference,
  readCommittedDifference,
  readListedPaths,
  type CheckoutDifference,
} from "./relation-web-git-change.js";
import { relationHeaderReach } from "./relation-web-header-reach.js";
import { pathNode, RELATION_WEB_EXTRACTOR_VERSION } from "./relation-web-model.js";
import {
  documentsNaming,
  relationDocumentsAt,
  relationPackagesAt,
  relationWebNeighborhood,
  type RelationNeighborhoodChange,
} from "./relation-web-neighborhood.js";
import { refreshRelationWeb } from "./relation-web-refresh.js";
import {
  relationDocumentFilesAt,
  updateRelationDocumentFiles,
  type RelationDocumentFile,
} from "./relation-web-store-files.js";
import { readStoredRelationWeb } from "./relation-web-store-schema.js";
import { writeStoredRelationWeb } from "./relation-web-store-transaction.js";
import {
  differingPaths,
  storedLineageIs,
  updateChangedRelationRows,
  type ChangedRelationRows,
} from "./relation-web-store-update.js";
import { RELATION_WEB_STATE_PATH } from "./relation-web-store.js";
import { buildRelationWeb, type RelationWeb, type RelationWebDocuments } from "./relation-web.js";
import { stopPastDeadline, WorkDeadlineExceededError } from "./work-deadline.js";

/** What a refreshed web says about one change. */
export interface RelationWebOfChange {
  /** The web, or the part of it that decides which documents the change makes suspect. */
  web: RelationWeb;
  /**
   * The documents whose place in the summary set the refresh may have changed, with what they link,
   * before and after it. Null when no web was stored before.
   */
  summaries: { before: RelationWebDocuments; after: RelationWebDocuments } | null;
}

/**
 * Every path whose stored rows may be wrong → whether the checkout lists it. Null when the stored
 * web cannot say, so the whole checkout has to be looked at. A changed ignore rule needs no more
 * than this: a file it shows is untracked now, and one it hides was, so the basis names it.
 */
async function pathsToLookAt(
  root: string,
  stored: StoredChangeBasis,
  deadlineAt: number | undefined,
): Promise<{ checkout: CheckoutDifference; revision: string; paths: Map<string, boolean> } | null> {
  const checkout = await readCheckoutDifference(root);
  stopPastDeadline(deadlineAt);
  if (checkout === null || checkout.revision === null) return null;
  const committed = await readCommittedDifference(root, stored.revision, checkout.revision);
  stopPastDeadline(deadlineAt);
  if (committed === null) return null;
  const paths = new Map([...committed, ...checkout.paths]);
  const again = stored.basis.recheck.filter((path) => !paths.has(path));
  if (paths.size + again.length > MAXIMUM_CHANGED_PATHS) return null;
  const listed = await readListedPaths(root, again);
  if (listed === null) return null;
  for (const path of again) paths.set(path, listed.has(path));
  return { checkout, revision: checkout.revision, paths };
}

/**
 * The looked-at manifests to look at again, or null when they no longer name the packages the
 * stored web has at their places.
 */
async function manifestsOfSamePackages(
  root: string,
  store: string,
  paths: ReadonlyMap<string, boolean>,
  beganAt: Date,
): Promise<string[] | null> {
  const manifests = [...paths.keys()].filter(relationPackageManifest);
  if (manifests.length === 0) return [];
  const { packages: found, recheck } = await relationWorkspacePackages(
    root,
    manifests.filter((path) => paths.get(path)),
    beganAt,
  );
  const stored = readStoredRelationWeb(store, (database) =>
    relationPackagesAt(database, manifests.map(relationPackageDirectory)),
  );
  const names = new Map(stored?.map((item) => [item.directory, item.name]));
  return stored?.length === found.length &&
    found.every((item) => names.get(item.directory) === item.name)
    ? recheck
    : null;
}

/**
 * The documents whose place in the summary set these rows may change: those written, and those
 * naming one that appears, goes, or becomes or stops being historical. Read before the write.
 */
function summariesTouched(database: DatabaseSync, changed: ChangedRelationRows): string[] {
  const paths = [...changed.paths.keys()].filter(relationWebReadsDocument);
  const before = relationDocumentsAt(database, paths).documents;
  const after = new Map(changed.documents.map((document) => [document.path, document]));
  const moved = paths.filter(
    (path) => before.get(path)?.historical !== after.get(path)?.historical,
  );
  return [...new Set([...paths, ...documentsNaming(database, moved.map(pathNode))])];
}

/** Why no web could be brought up to date; the stored one stays. It carries no document text. */
export interface RelationWebRefreshFailure {
  failure: string;
}

/** What a refresh that changed no document says of the summary set. */
const NO_SUMMARIES = { before: { documents: new Map() }, after: { documents: new Map() } };

const sameFile = (
  left: RelationDocumentFile | undefined,
  right: RelationDocumentFile | undefined,
): boolean =>
  left?.stamp === right?.stamp &&
  left?.contentHash === right?.contentHash &&
  left?.markedHistorical === right?.markedHistorical;

type ChangeRefreshInput = {
  now: Date;
  deadlineAt?: number | undefined;
  change: RelationNeighborhoodChange;
};

/** Null when the stored web cannot be brought up to date from the change alone. */
async function refreshFromChange(
  root: string,
  input: ChangeRefreshInput,
): Promise<RelationWebOfChange | null> {
  const store = resolve(root, RELATION_WEB_STATE_PATH);
  const stored = readStoredRelationWeb(store, (database) => ({
    change: storedChangeBasis(database),
    derived: storedDerivedBasis(database),
  }));
  const last = stored?.change ?? null;
  const derived = stored?.derived ?? null;
  if (last?.basis.extractorVersion !== RELATION_WEB_EXTRACTOR_VERSION || derived === null)
    return null;
  const [looked, taxonomy, lineage] = await Promise.all([
    pathsToLookAt(root, last, input.deadlineAt),
    relationWebTaxonomy(root),
    relationLineage(root),
  ]);
  stopPastDeadline(input.deadlineAt);
  const nextDerived: DerivedBasis = {
    ...recordRootsAfter(await readRecordRoots(root, taxonomy), derived),
    wholeAt: derived.wholeAt,
  };
  // Other record roots change what every document governs.
  if (canonicalJson(nextDerived.recordRoots) !== canonicalJson(derived.recordRoots)) return null;
  const layout = relationLayoutDigest(taxonomy);
  if (looked === null || layout !== last.basis.layout) return null;
  const { checkout, paths, revision } = looked;
  const manifests = await manifestsOfSamePackages(root, store, paths, input.now);
  if (manifests === null) return null;
  const documentPaths = [...paths.keys()].filter(relationWebReadsDocument);
  const kept = readStoredRelationWeb(store, (database) => ({
    documents: relationDocumentsAt(database, documentPaths).documents,
    files: relationDocumentFilesAt(database, documentPaths),
    links: storedLinks(database, documentPaths),
  }));
  if (kept === null) return null;
  const read = await readRelationDocuments({
    root,
    files: documentPaths.filter((path) => paths.get(path)),
    taxonomy,
    stored: kept,
    beganAt: input.now,
  });
  // The rows would be of two commits. The whole refresh reads them again and stores what it can.
  if (await checkoutMoved(root, checkout)) return null;
  const build = buildRelationWeb(
    {
      documents: read.documents,
      trackedFiles: [],
      packages: [],
      commands: [],
      lineage: [],
      archiveScopes: archiveScopes(taxonomy),
      observedRevision: revision,
    },
    kept.documents,
  );
  const documents = [...build.web.documents.values()];
  const files = new Map<string, RelationDocumentFile>();
  for (const { path, contentHash } of documents) {
    const stamp = read.stamps.get(path);
    if (stamp !== undefined)
      files.set(path, { stamp, contentHash, markedHistorical: build.markedHistorical.has(path) });
  }
  const basis = relationWebChangeBasis(layout, [
    ...checkout.paths.keys(),
    ...manifests,
    ...read.recheck,
  ]);
  const changed: ChangedRelationRows = { paths, documents, lineage };
  const answer = (database: DatabaseSync): RelationWeb =>
    relationWebNeighborhood(
      database,
      input.change,
      relationHeaderReach(database, input.change.changedPaths),
    );
  stopPastDeadline(input.deadlineAt);
  const same =
    revision === last.revision &&
    canonicalJson(basis) === canonicalJson(last.basis) &&
    canonicalJson(nextDerived) === canonicalJson(derived) &&
    documentPaths.every((path) => sameFile(files.get(path), kept.files.get(path)));
  // Nothing to write when the checkout is as the stored web has it: the common look.
  const unchanged = same
    ? readStoredRelationWeb(store, (database) =>
        storedChangeBasis(database)?.token === last.token &&
        differingPaths(database, changed).length === 0 &&
        storedLineageIs(database, lineage)
          ? answer(database)
          : null,
      )
    : null;
  if (unchanged !== null) return { web: unchanged, summaries: NO_SUMMARIES };
  return writeStoredRelationWeb(store, (database) => {
    // Another process may have stored a web since; what changed after that one is not known here.
    if (storedChangeBasis(database)?.token !== last.token) return null;
    const touched = summariesTouched(database, changed);
    const before = relationDocumentsAt(database, touched);
    derivingFromChange(
      database,
      {
        paths: differingPaths(database, changed),
        links: read.links,
        basis: nextDerived,
      },
      () => {
        updateStoredBuild(database, {
          observedRevision: revision,
          builtAt: input.now.toISOString(),
          basis,
        });
        updateChangedRelationRows(database, changed);
      },
    );
    updateRelationDocumentFiles(database, files, documentPaths);
    return {
      web: answer(database),
      summaries: { before, after: relationDocumentsAt(database, touched) },
    };
  });
}

/**
 * Refreshes the stored web and returns what judges `change` on it: the answers are those of the
 * whole web after `refreshRelationWeb`. A stored web that says what it was built from is brought up
 * to date from what Git says changed since; any other is built whole. A refresh that fails says why,
 * and one past `deadlineAt` writes nothing and throws `WorkDeadlineExceededError`.
 */
export async function refreshRelationWebOfChange(
  root: string,
  input: ChangeRefreshInput,
): Promise<RelationWebOfChange | RelationWebRefreshFailure> {
  try {
    const part = await refreshFromChange(root, input);
    if (part !== null) return part;
  } catch (error) {
    if (error instanceof WorkDeadlineExceededError) throw error;
    // A stored web that cannot be read was built whole above. What is left is the checkout or the
    // write, which the whole refresh needs too: the caller records the change as unchecked.
    return { failure: error instanceof Error ? error.message : String(error) };
  }
  const { now, deadlineAt } = input;
  stopPastDeadline(deadlineAt);
  const refresh = await refreshRelationWeb(root, { commands: "stored", now, deadlineAt });
  if (refresh.status !== "current") return { failure: refresh.message };
  return {
    web: refresh.web,
    summaries: refresh.previous === null ? null : { before: refresh.previous, after: refresh.web },
  };
}
