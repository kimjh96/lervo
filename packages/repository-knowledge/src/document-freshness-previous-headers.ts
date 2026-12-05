import { gitDocumentLifecyclePort } from "./document-lifecycle-git.js";
import { extractRelationDocument } from "./relation-web-extraction.js";
import type { RelationDocumentExtraction } from "./relation-web-model.js";
import type { RelationWeb } from "./relation-web.js";

const markdownPattern = /\.mdx?$/iu;
const declarationKinds = new Set(["supersedes", "supersedes_part", "amends"]);

/**
 * The extractions at `base` of every changed document that declares a header
 * relation now, so a declaration it already made is not new. Only such a document can have made
 * one, so no other document is read; a document absent there was added, and all it declares is
 * new. One batched read covers them all, and a read that fails throws.
 */
export async function previousHeaderExtractions(
  root: string,
  web: RelationWeb,
  base: string,
  paths: readonly string[],
): Promise<Map<string, RelationDocumentExtraction>> {
  const declaring = paths.filter(
    (path) =>
      markdownPattern.test(path) &&
      (web.documents
        .get(path)
        ?.edges.some(
          (edge) => declarationKinds.has(edge.kind) && edge.evidence.sourceDocument === path,
        ) ??
        false),
  );
  const blobs = await gitDocumentLifecyclePort(root).blobs(
    declaring.map((path) => `${base}:${path}`),
  );
  const previous = new Map<string, RelationDocumentExtraction>();
  for (const path of declaring) {
    const content = blobs.get(`${base}:${path}`);
    if (content !== null && content !== undefined)
      previous.set(path, extractRelationDocument({ path, content, observedRevision: base }));
  }
  return previous;
}
