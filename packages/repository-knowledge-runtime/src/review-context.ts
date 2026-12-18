export {
  KnowledgeReviewContextError,
  type SemanticReviewContextDocument,
  type ReviewContextSkip,
} from "@lervo/repository-context";
import {
  loadCanonicalReviewContext as loadContext,
  type ReviewContextSkip,
} from "@lervo/repository-context";

/** Keep skip evidence separate from the exact loaded bindings passed to both reviewers. */
export async function loadCanonicalReviewContext(input: Parameters<typeof loadContext>[0]) {
  const skipped: ReviewContextSkip[] = [];
  const documents = await loadContext({ ...input, onSkipped: (item) => skipped.push(item) });
  return { documents, skipped };
}

/** How deep a failure's cause chain is read for its document and its original cause. */
const MAXIMUM_CAUSE_DEPTH = 8;

/**
 * Private CAS evidence may identify the failed repository document; events keep only the code.
 * ADR-0818: when the failure wraps another error, the deepest one is kept too, so a context load
 * that names no document still leaves its original cause for diagnosis.
 */
export function reviewContextFailureDetail(error: unknown) {
  return { ...failedDocument(error), originalCause: originalCause(error) };
}

function failedDocument(error: unknown) {
  for (
    let depth = 0;
    depth < MAXIMUM_CAUSE_DEPTH && error instanceof Error;
    depth++, error = error.cause
  ) {
    const detail = error as Error & { documentPath?: unknown; documentReason?: unknown };
    if (
      typeof detail.documentPath === "string" &&
      detail.documentPath.length <= 500 &&
      !/[\\:\0]/u.test(detail.documentPath) &&
      detail.documentPath.split("/").every((part) => part && part !== "." && part !== "..")
    )
      return {
        documentPath: detail.documentPath,
        documentReason: typeof detail.documentReason === "string" ? detail.documentReason : null,
      };
  }
  return { documentPath: null, documentReason: null };
}

/** The deepest error the failure wraps, or null when it wraps none. */
function originalCause(error: unknown) {
  let deepest: Error | null = null;
  for (
    let depth = 0, current = error instanceof Error ? error.cause : undefined;
    depth < MAXIMUM_CAUSE_DEPTH && current instanceof Error;
    depth++, current = current.cause
  )
    deepest = current;
  if (deepest === null) return null;
  const code = (deepest as Error & { code?: unknown }).code;
  return {
    name: deepest.name.slice(0, 100),
    code: typeof code === "string" ? code.slice(0, 100) : null,
    message: deepest.message.slice(0, 8192),
  };
}
