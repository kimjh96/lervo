import { resolve } from "node:path";

import {
  connectionDocumentsOfWeb,
  documentFreshnessUnconnected,
} from "./document-freshness-connection.js";
import { storedConnectionDocuments } from "./document-freshness-connection-store.js";
import { documentFreshnessKind } from "./document-freshness-kind.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import type { DocumentTextFactsReader } from "./document-text-facts.js";
import {
  generatedMarkersOf,
  observeToolGeneratedDocuments,
} from "./document-tool-ownership-observation.js";
import { refreshRelationWebOfCheckout } from "./relation-web-checkout-refresh.js";
import { buildRepositoryRelationWeb, readCurrentRelationWeb } from "./relation-web-refresh.js";
import { readStoredRelationWeb, RELATION_WEB_STATE_PATH } from "./relation-web-store-schema.js";
import type { RelationWeb } from "./relation-web.js";
import type {
  KnowledgeLintIssue,
  RepositoryKnowledgePolicy,
  RepositorySource,
  UnstoredPreparationCache,
} from "./types.js";

/**
 * Where a lint takes the relation web from. `refresh` brings the stored web to the checkout and
 * keeps it, so the next lint reads only the documents that moved; `read` writes nothing.
 */
export type LintRelationWeb = "read" | "refresh";

/** Why a web that was just stored is not kept: its store did not give it back. */
const STORED_WEB_UNREADABLE = "relation_web_unreadable";

/** At most this many paths are listed; the count covers the rest. */
export const MAXIMUM_LISTED_UNCONNECTED_DOCUMENTS = 8;

/**
 * ADR-0716: one aggregate `document_unconnected` finding with the count and at most 8 paths, never
 * one per document. No provider watches these documents.
 */
export function documentUnconnectedIssue(paths: readonly string[]): KnowledgeLintIssue | null {
  if (paths.length === 0) return null;
  const listed = paths.slice(0, MAXIMUM_LISTED_UNCONNECTED_DOCUMENTS);
  const more = paths.length - listed.length;
  return {
    code: "document_unconnected",
    severity: "warning",
    path: ".",
    message: `${paths.length} living documents name no code path, package, or command, so no code change reaches them: ${listed.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`,
  };
}

type Living = Parameters<typeof documentFreshnessUnconnected>[1];

/** The unconnected documents, and why the web could not be kept for the next lint if it was not. */
async function unconnectedDocuments(
  root: string,
  from: LintRelationWeb,
  now: Date,
  living: Living,
): Promise<{ candidates: string[]; unstored: UnstoredPreparationCache[] }> {
  const ofWeb = (web: RelationWeb) =>
    documentFreshnessUnconnected(connectionDocumentsOfWeb(web), living);
  if (from === "read")
    return { candidates: ofWeb(await readCurrentRelationWeb(root)), unstored: [] };
  const failed = await refreshRelationWebOfCheckout(root, now);
  const stored =
    failed !== null
      ? null
      : readStoredRelationWeb(resolve(root, RELATION_WEB_STATE_PATH), (database) =>
          documentFreshnessUnconnected(storedConnectionDocuments(database), living),
        );
  if (stored !== null) return { candidates: stored, unstored: [] };
  // A web that cannot be stored can still be built from the checkout.
  return {
    candidates: ofWeb((await buildRepositoryRelationWeb(root, { commands: "stored" })).web),
    unstored: [
      {
        cache: "relation-web",
        code: "preparation_cache_write_failed",
        reason: failed?.failure ?? STORED_WEB_UNREADABLE,
      },
    ],
  };
}

/**
 * The lint finding for `lervo knowledge lint`. Tool ownership is observed only for the unconnected
 * candidates, because its history lookup grows with the paths it is given. A web that cannot be
 * read or built is reported as unchecked, never as every document connected.
 */
export async function lintUnconnectedDocuments(input: {
  root: string;
  policy: RepositoryKnowledgePolicy;
  scan: { sources: readonly RepositorySource[] };
  factsOf: DocumentTextFactsReader;
  relationWeb: LintRelationWeb;
  now: Date;
}): Promise<{ issues: KnowledgeLintIssue[]; unstored: UnstoredPreparationCache[] }> {
  const { recordRoots } = documentFreshnessPolicy(input.policy);
  const living: Living = ({ path, historical }) =>
    documentFreshnessKind({ path, recordRoots, historical, toolGenerated: false }) === "living";
  let taken: Awaited<ReturnType<typeof unconnectedDocuments>>;
  try {
    taken = await unconnectedDocuments(input.root, input.relationWeb, input.now, living);
  } catch {
    return {
      unstored: [],
      issues: [
        {
          code: "document_unconnected_unchecked",
          severity: "warning",
          path: ".",
          message:
            "Lervo could not read or build the relation web, so unconnected documents were not checked.",
        },
      ],
    };
  }
  const { candidates, unstored } = taken;
  const named = new Set(candidates);
  const toolGenerated = await observeToolGeneratedDocuments({
    repositoryRoot: input.root,
    paths: candidates,
    markers: generatedMarkersOf(
      input.scan.sources.filter(({ path }) => named.has(path)),
      input.factsOf,
    ),
  });
  const issue = documentUnconnectedIssue(candidates.filter((path) => !toolGenerated.has(path)));
  return { issues: issue === null ? [] : [issue], unstored };
}
