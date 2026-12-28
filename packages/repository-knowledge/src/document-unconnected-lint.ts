import { resolve } from "node:path";

import { documentFreshnessUnconnected } from "./document-freshness-connection.js";
import { documentFreshnessKind } from "./document-freshness-kind.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import type { DocumentTextFactsReader } from "./document-text-facts.js";
import {
  generatedMarkersOf,
  observeToolGeneratedDocuments,
} from "./document-tool-ownership-observation.js";
import { refreshRelationWebOfChange } from "./relation-web-change-refresh.js";
import { buildRepositoryRelationWeb, readCurrentRelationWeb } from "./relation-web-refresh.js";
import { readRelationWebStore, RELATION_WEB_STATE_PATH } from "./relation-web-store.js";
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

/** The web to judge by, and why it could not be kept for the next lint when it could not. */
async function relationWebOf(
  root: string,
  from: LintRelationWeb,
  now: Date,
): Promise<{ web: RelationWeb; unstored: UnstoredPreparationCache[] }> {
  if (from === "read") return { web: await readCurrentRelationWeb(root), unstored: [] };
  const change = { changedPaths: [], deletedPaths: [] };
  const refreshed = await refreshRelationWebOfChange(root, { now, change });
  const stored =
    "failure" in refreshed ? null : readRelationWebStore(resolve(root, RELATION_WEB_STATE_PATH));
  if (stored !== null) return { web: stored, unstored: [] };
  // A web that cannot be stored can still be built from the checkout.
  return {
    web: (await buildRepositoryRelationWeb(root, { commands: "stored" })).web,
    unstored: [
      {
        cache: "relation-web",
        code: "preparation_cache_write_failed",
        reason: "failure" in refreshed ? refreshed.failure : STORED_WEB_UNREADABLE,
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
  let taken: Awaited<ReturnType<typeof relationWebOf>>;
  try {
    taken = await relationWebOf(input.root, input.relationWeb, input.now);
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
  const { web, unstored } = taken;
  const { recordRoots } = documentFreshnessPolicy(input.policy);
  const candidates = documentFreshnessUnconnected(
    web,
    (path) =>
      documentFreshnessKind({
        path,
        recordRoots,
        historical: web.documents.get(path)?.historical ?? false,
        toolGenerated: false,
      }) === "living",
  );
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
