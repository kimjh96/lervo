// Refreshes the stored relation web from what changed since it was written, and reads back only the
// part a change is judged on. Its cost follows the change; Git still looks at every file once.
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { archiveScopes } from "./historical-documents.js";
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
  relationPackageManifest,
  relationWebTaxonomy,
  relationWorkspacePackages,
} from "./relation-web-checkout.js";
import { readRelationDocuments, relationWebReadsDocument } from "./relation-web-documents.js";
import {
  readCheckoutDifference,
  readCommittedDifference,
  readListedPaths,
} from "./relation-web-git-change.js";
import { relationHeaderReach } from "./relation-web-header-reach.js";
import { pathNode, RELATION_WEB_EXTRACTOR_VERSION } from "./relation-web-model.js";
import {
  documentsNaming,
  relationDocumentsAt,
  relationWebNeighborhood,
  type RelationNeighborhoodChange,
} from "./relation-web-neighborhood.js";
import { refreshRelationWeb } from "./relation-web-refresh.js";
import {
  relationDocumentFilesAt,
  updateRelationDocumentFiles,
  type RelationDocumentFile,
} from "./relation-web-store-files.js";
import { relationPackageOf, rows } from "./relation-web-store-rows.js";
import { readStoredRelationWeb } from "./relation-web-store-schema.js";
import { writeStoredRelationWeb } from "./relation-web-store-transaction.js";
import {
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

/** A change to one of these can change what Git lists or sees as changed at other paths. */
const GIT_RULE_FILE = /(?:^|\/)\.git(?:ignore|attributes)$/u;

/**
 * Every path whose stored rows may be wrong → whether the checkout lists it. Null when the stored
 * web cannot say, so the whole checkout has to be looked at.
 */
async function pathsToLookAt(
  root: string,
  stored: StoredChangeBasis,
  deadlineAt: number | undefined,
): Promise<{ revision: string; differing: Iterable<string>; paths: Map<string, boolean> } | null> {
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
  return [...paths.keys()].some((path) => GIT_RULE_FILE.test(path))
    ? null
    : { revision: checkout.revision, differing: checkout.paths.keys(), paths };
}

/** Whether the looked-at manifests still name the packages the stored web has at their places. */
async function samePackages(
  root: string,
  store: string,
  paths: ReadonlyMap<string, boolean>,
): Promise<boolean> {
  const manifests = [...paths.keys()].filter(relationPackageManifest);
  if (manifests.length === 0) return true;
  const found = await relationWorkspacePackages(
    root,
    manifests.filter((path) => paths.get(path)),
  );
  const directories = manifests.map((path) => path.slice(0, path.lastIndexOf("/")));
  const stored = readStoredRelationWeb(store, (database) =>
    rows(
      database,
      "SELECT name, directory FROM packages WHERE directory IN (SELECT value FROM json_each(?))",
      directories,
    ).map(relationPackageOf),
  );
  const names = new Map(stored?.map((item) => [item.directory, item.name]));
  return (
    stored?.length === found.length &&
    found.every((item) => names.get(item.directory) === item.name)
  );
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
  const stored = readStoredRelationWeb(store, storedChangeBasis);
  if (stored?.basis.extractorVersion !== RELATION_WEB_EXTRACTOR_VERSION) return null;
  const [looked, taxonomy, lineage] = await Promise.all([
    pathsToLookAt(root, stored, input.deadlineAt),
    relationWebTaxonomy(root),
    relationLineage(root),
  ]);
  stopPastDeadline(input.deadlineAt);
  const layout = relationLayoutDigest(taxonomy);
  if (looked === null || layout !== stored.basis.layout) return null;
  const { paths, revision } = looked;
  if (!(await samePackages(root, store, paths))) return null;
  const documentPaths = [...paths.keys()].filter(relationWebReadsDocument);
  const kept = readStoredRelationWeb(store, (database) => ({
    documents: relationDocumentsAt(database, documentPaths).documents,
    files: relationDocumentFilesAt(database, documentPaths),
  }));
  if (kept === null) return null;
  const read = await readRelationDocuments({
    root,
    files: documentPaths.filter((path) => paths.get(path)),
    taxonomy,
    stored: kept,
    beganAt: input.now,
  });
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
  const basis = relationWebChangeBasis(layout, [...looked.differing, ...read.recheck]);
  const changed: ChangedRelationRows = { paths, documents, lineage };
  stopPastDeadline(input.deadlineAt);
  return writeStoredRelationWeb(store, (database) => {
    // Another process may have stored a web since; what changed after that one is not known here.
    if (storedChangeBasis(database)?.token !== stored.token) return null;
    const touched = summariesTouched(database, changed);
    const before = relationDocumentsAt(database, touched);
    updateStoredBuild(database, {
      observedRevision: revision,
      builtAt: input.now.toISOString(),
      basis,
    });
    updateChangedRelationRows(database, changed);
    updateRelationDocumentFiles(database, files, documentPaths);
    return {
      web: relationWebNeighborhood(
        database,
        input.change,
        relationHeaderReach(database, input.change.changedPaths),
      ),
      summaries: { before, after: relationDocumentsAt(database, touched) },
    };
  });
}

/**
 * Refreshes the stored web and returns what judges `change` on it: the answers are those of the
 * whole web after `refreshRelationWeb`. A stored web that says what it was built from is brought up
 * to date from what Git says changed since; any other is built whole. A refresh that fails is null,
 * and one past `deadlineAt` writes nothing and throws `WorkDeadlineExceededError`.
 */
export async function refreshRelationWebOfChange(
  root: string,
  input: ChangeRefreshInput,
): Promise<RelationWebOfChange | null> {
  try {
    const part = await refreshFromChange(root, input);
    if (part !== null) return part;
  } catch (error) {
    // The whole refresh below meets the same failure and names it, or repairs the stored web.
    if (error instanceof WorkDeadlineExceededError) throw error;
  }
  const { now, deadlineAt } = input;
  stopPastDeadline(deadlineAt);
  const refresh = await refreshRelationWeb(root, { commands: "stored", now, deadlineAt });
  if (refresh.status !== "current") return null;
  return {
    web: refresh.web,
    summaries: refresh.previous === null ? null : { before: refresh.previous, after: refresh.web },
  };
}
