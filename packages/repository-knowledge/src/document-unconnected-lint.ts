import { documentFreshnessUnconnected } from "./document-freshness-connection.js";
import { documentFreshnessKind } from "./document-freshness-kind.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import { observeToolGeneratedDocuments } from "./document-tool-ownership-observation.js";
import { readCurrentRelationWeb } from "./relation-web-refresh.js";
import type { RelationWeb } from "./relation-web.js";
import type { KnowledgeLintIssue, RepositoryKnowledgePolicy } from "./types.js";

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

/**
 * The lint finding for `lervo knowledge lint`. Tool ownership is observed only for the unconnected
 * candidates, because its history lookup grows with the paths it is given. A web that cannot be
 * read or built is reported as unchecked, never as every document connected.
 */
export async function lintUnconnectedDocuments(input: {
  root: string;
  policy: RepositoryKnowledgePolicy;
}): Promise<KnowledgeLintIssue[]> {
  let web: RelationWeb;
  try {
    web = await readCurrentRelationWeb(input.root);
  } catch {
    return [
      {
        code: "document_unconnected_unchecked",
        severity: "warning",
        path: ".",
        message:
          "Lervo could not read or build the relation web, so unconnected documents were not checked.",
      },
    ];
  }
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
  const toolGenerated = await observeToolGeneratedDocuments({
    repositoryRoot: input.root,
    paths: candidates,
  });
  const issue = documentUnconnectedIssue(candidates.filter((path) => !toolGenerated.has(path)));
  return issue === null ? [] : [issue];
}
