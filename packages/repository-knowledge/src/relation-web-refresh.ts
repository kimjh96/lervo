import { lstat, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

import { readRecordRoots } from "./document-record-roots.js";
import { archiveScopes } from "./historical-documents.js";
import { readStoredLinks } from "./link-web-store.js";
import { relationLayoutDigest, relationWebChangeBasis } from "./relation-web-change-basis.js";
import {
  relationLineage,
  relationWebTaxonomy,
  relationWorkspacePackages,
} from "./relation-web-checkout.js";
import { readRelationDocuments } from "./relation-web-documents.js";
import {
  checkoutMoved,
  headRevision,
  readCheckoutDifference,
  readFilesOf,
  repositoryTrackedFiles,
} from "./relation-web-git-change.js";
import { RELATION_WEB_EXTRACTOR_VERSION } from "./relation-web-model.js";
import {
  readRelationDocumentFiles,
  type RelationDocumentFile,
} from "./relation-web-store-files.js";
import {
  readRelationWebBuildBase,
  readRelationWebRevision,
  readRelationWebStore,
  RELATION_WEB_STATE_PATH,
  writeRelationWebStore,
  type RelationWebBuildFacts,
} from "./relation-web-store.js";
import { buildRelationWeb, type RelationWeb, type RelationWebDocuments } from "./relation-web.js";
import { stopPastDeadline, WorkDeadlineExceededError } from "./work-deadline.js";

/**
 * The outcome of one relation web refresh (ADR-0562).
 *
 * - `current`: the web was rebuilt from the checkout; `extracted` documents were extracted
 *   again and `reused` kept their extraction. `previous` holds the documents stored before it.
 * - `stale` (`relation_web_stale`): the build or the store write failed. The previous stored web,
 *   if any, stays in place and is returned; `message` carries no document text.
 */
export type RelationWebRefresh =
  | {
      status: "current";
      web: RelationWeb;
      previous: RelationWebDocuments | null;
      extracted: number;
      reused: number;
      durationMs: number;
    }
  | {
      status: "stale";
      code: "relation_web_stale";
      message: string;
      web: RelationWeb | null;
    };

/** The private store path; the state directory is created with mode 0700 and never followed. */
export async function relationWebStorePath(root: string): Promise<string> {
  const directory = resolve(root, ".lervo/state");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error("Unsafe Lervo state directory.");
  return resolve(root, RELATION_WEB_STATE_PATH);
}

export interface RelationWebBuildResult {
  web: RelationWeb;
  previous: RelationWebDocuments | null;
  extracted: number;
  reused: number;
  /** What this build knows beside the web, for `writeRelationWebStore`. */
  facts: RelationWebBuildFacts;
}

/**
 * ADR-0562: builds the relation web of one checkout without writing it. A document whose file was
 * not written since the stored web is not read, and one whose bytes are unchanged keeps its stored
 * extraction. A caller that stores the build gives `now`, a time no later than this call, so the
 * files it read can be known unchanged later. `commands` is the CLI command catalog; `"stored"` keeps
 * the catalog of the stored web, because only the CLI knows its own usage text. Past `deadlineAt`
 * (`performance.now()`), the build stops before its next step with `WorkDeadlineExceededError`.
 */
export async function buildRepositoryRelationWeb(
  root: string,
  input: {
    commands: readonly string[] | "stored";
    now?: Date | undefined;
    deadlineAt?: number | undefined;
  },
): Promise<RelationWebBuildResult> {
  // The difference comes before every read, so what changes meanwhile differs from it next time.
  // What changes and is put back meanwhile does not: `moved` and the rechecked paths answer for it.
  const checkout = input.now === undefined ? null : await readCheckoutDifference(root);
  const files = await (checkout === null
    ? repositoryTrackedFiles(root)
    : readFilesOf(root, checkout));
  stopPastDeadline(input.deadlineAt);
  const taxonomy = await relationWebTaxonomy(root);
  const [recordRoots, workspace, lineageRecords, revision] = await Promise.all([
    readRecordRoots(root, taxonomy),
    relationWorkspacePackages(root, files, input.now ?? null),
    relationLineage(root),
    checkout === null ? headRevision(root) : checkout.revision,
  ]);
  stopPastDeadline(input.deadlineAt);
  // Reading never creates the state directory, so a read-only caller writes nothing.
  const store = resolve(root, RELATION_WEB_STATE_PATH);
  const previous = readRelationWebBuildBase(store);
  const { documents, links, stamps, recheck } = await readRelationDocuments({
    root,
    files,
    taxonomy,
    stored: {
      documents: previous?.documents ?? new Map(),
      links: previous === null ? new Map() : readStoredLinks(store),
      files: previous === null ? new Map() : readRelationDocumentFiles(store),
    },
    beganAt: input.now ?? null,
  });
  const moved = checkout !== null && (await checkoutMoved(root, checkout));
  stopPastDeadline(input.deadlineAt);
  const build = buildRelationWeb(
    {
      documents,
      trackedFiles: files,
      packages: workspace.packages,
      commands: input.commands === "stored" ? (previous?.commands ?? []) : input.commands,
      lineage: lineageRecords,
      archiveScopes: archiveScopes(taxonomy),
      // Rows of two commits describe neither: no reader may take this web for that of one, and
      // without a revision its basis is not stored either.
      observedRevision: moved ? null : revision,
    },
    previous?.documents,
  );
  const known = new Map(
    [...stamps].map(([path, stamp]): [string, RelationDocumentFile] => [
      path,
      {
        stamp,
        contentHash: build.web.documents.get(path)!.contentHash,
        markedHistorical: build.markedHistorical.has(path),
      },
    ]),
  );
  return {
    web: build.web,
    previous,
    extracted: build.extracted,
    reused: build.reused,
    facts: {
      files: known,
      basis:
        checkout === null
          ? null
          : relationWebChangeBasis(relationLayoutDigest(taxonomy), [
              ...checkout.paths.keys(),
              ...workspace.recheck,
              ...recheck,
            ]),
      links,
      recordRoots,
    },
  };
}

/**
 * The relation web that describes HEAD without writing: the stored web when it was built at HEAD
 * under this extractor version, otherwise one built from the checkout.
 */
export async function readCurrentRelationWeb(root: string): Promise<RelationWeb> {
  const store = resolve(root, RELATION_WEB_STATE_PATH);
  const head = await headRevision(root);
  const stored =
    head !== null && readRelationWebRevision(store) === head ? readRelationWebStore(store) : null;
  if (
    stored !== null &&
    // Another process may have stored a web of another revision between the two reads.
    stored.observedRevision === head &&
    [...stored.documents.values()].every(
      (document) => document.extractorVersion === RELATION_WEB_EXTRACTOR_VERSION,
    )
  )
    return stored;
  return (await buildRepositoryRelationWeb(root, { commands: "stored" })).web;
}

/**
 * Rebuilds and stores the web, keeping the stored document lifecycle rows of documents that still
 * exist. `durationMs` covers reading, extraction, and the store write. A refresh that reaches
 * `deadlineAt` before the write writes nothing and throws `WorkDeadlineExceededError`: its caller
 * stopped waiting, so it is neither `current` nor a failed build.
 */
export async function refreshRelationWeb(
  root: string,
  input: {
    commands: readonly string[] | "stored";
    now: Date;
    clock?: () => number;
    deadlineAt?: number | undefined;
  },
): Promise<RelationWebRefresh> {
  let path: string | null = null;
  try {
    const clock = input.clock ?? (() => performance.now());
    const started = clock();
    path = await relationWebStorePath(root);
    const build = await buildRepositoryRelationWeb(root, input);
    stopPastDeadline(input.deadlineAt);
    writeRelationWebStore(path, build.web, input.now.toISOString(), "keep", build.facts);
    return {
      status: "current",
      web: build.web,
      previous: build.previous,
      extracted: build.extracted,
      reused: build.reused,
      durationMs: Math.round(clock() - started),
    };
  } catch (error) {
    if (error instanceof WorkDeadlineExceededError) throw error;
    return {
      status: "stale",
      code: "relation_web_stale",
      message: error instanceof Error ? error.message : String(error),
      web: path === null ? null : readRelationWebStore(path),
    };
  }
}
