import { extractDocumentReferences, type DocumentReference } from "./document-references.js";
import type { DocumentFreshnessReference } from "./document-freshness-contract.js";

/** Read-only view of the current tree; the caller owns the filesystem or snapshot behind it. */
export interface DocumentFreshnessTreeOracle {
  exists(path: string): boolean;
  /** UTF-8 text of a current file, or null when absent, not a file, or above the read bound. */
  readText(path: string): string | null;
  /** True when the repository root contains this first path segment. */
  topLevel(segment: string): boolean;
}

/** A line that explicitly records history may keep a reference to a removed path. */
const historicalLine =
  /\b(?:historical|historically|archived|superseded|formerly|previously|removed|deleted|legacy)\b/iu;

export function isHistoricalReferenceLine(line: string): boolean {
  return historicalLine.test(line);
}

function symbolPresent(text: string, symbol: string): boolean {
  const name = symbol.split(".").at(-1)!;
  const escaped = name.replace(/[$]/gu, "\\$");
  return new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`, "u").test(text);
}

/**
 * The same resolution rule ADR-0464 lint applies: a weak path counts only when its first segment
 * exists, and a `path: Symbol` span also needs the symbol as a whole identifier in the file.
 */
export function documentReferenceResolved(
  reference: Pick<DocumentReference, "kind" | "target" | "symbol" | "weak">,
  oracle: DocumentFreshnessTreeOracle,
): boolean {
  if (reference.weak === true && !oracle.topLevel(reference.target.split("/")[0]!)) return true;
  if (!oracle.exists(reference.target)) return false;
  if (reference.kind !== "code_symbol" || reference.symbol === undefined) return true;
  const text = oracle.readText(reference.target);
  return text === null || symbolPresent(text, reference.symbol);
}

/**
 * ADR-0944: a link written from the root whose first directory the repository does not have, such as
 * `/Users/someone/project/file.py`, names a place on some machine or site, not a repository file.
 * A lone segment such as `/guide.md` can be a mistyped root file, so it stays a repository link.
 */
function linkLeadsOutside(
  reference: Pick<DocumentReference, "kind" | "target" | "fromRoot">,
  oracle: DocumentFreshnessTreeOracle,
): boolean {
  const segments = reference.target.split("/");
  return reference.fromRoot === true && segments.length > 1 && !oracle.topLevel(segments[0]!);
}

/** Whether history may say that this absent target was never part of the repository. */
export function freshnessReferenceMayBeNeverTracked(
  reference: Pick<DocumentFreshnessReference, "kind" | "resolved" | "outside">,
): boolean {
  return !reference.resolved && (reference.kind === "path_mention" || reference.outside === true);
}

/**
 * What history is asked about one reference. A link that leads outside keeps what is written after
 * a colon in its last segment, such as the line in `/old/state.py:133`; the file may have been
 * tracked without it, so history is asked about both.
 */
export function freshnessReferenceHistoryTargets(
  reference: Pick<DocumentFreshnessReference, "target" | "outside">,
): string[] {
  if (reference.outside !== true) return [reference.target];
  return [...new Set([reference.target, reference.target.replace(/:[^/]*$/u, "")])];
}

/**
 * ADR-0558: a reference is stale evidence only when its target is absent now and is not one that
 * the repository never tracked. Every freshness gate asks this one question.
 */
export function freshnessReferenceMissing(
  reference: Pick<DocumentFreshnessReference, "resolved" | "neverTracked">,
): boolean {
  return !reference.resolved && !reference.neverTracked;
}

/** Marks the absent mentions and outside links the repository never tracked (ADR-0558, ADR-0944). */
export function markNeverTrackedReferences(
  references: readonly DocumentFreshnessReference[],
  neverTracked: ReadonlySet<string>,
): DocumentFreshnessReference[] {
  return references.map((reference) => ({
    ...reference,
    neverTracked:
      freshnessReferenceMayBeNeverTracked(reference) &&
      freshnessReferenceHistoryTargets(reference).every((target) => neverTracked.has(target)),
  }));
}

/**
 * Outgoing references of one document with their current resolution. `neverTracked` holds the
 * targets that no commit reachable from HEAD ever contained; a path mention and a link that leads
 * outside can use it, because any other Markdown link to a missing target is a broken link.
 */
export function documentFreshnessReferences(input: {
  path: string;
  content: string;
  oracle: DocumentFreshnessTreeOracle;
  neverTracked?: ReadonlySet<string>;
}): DocumentFreshnessReference[] {
  return markNeverTrackedReferences(
    extractDocumentReferences(input).map((reference) => {
      const resolved = documentReferenceResolved(reference, input.oracle);
      return {
        line: reference.line,
        target: reference.target,
        kind: reference.kind === "markdown_link" ? "link" : "path_mention",
        symbol: reference.symbol ?? null,
        resolved,
        ...(!resolved && linkLeadsOutside(reference, input.oracle)
          ? { outside: true as const }
          : {}),
        neverTracked: false,
      };
    }),
    input.neverTracked ?? new Set(),
  );
}

/**
 * References in `content` that do not resolve and do not sit on a historical line. Used by the
 * `references_resolve` check, so an edit can never introduce or keep an unresolved reference.
 * `neverTracked` exempts the mentions and outside links the source already had as never tracked; an
 * edit cannot introduce a new untracked path, because that set comes from the source finding.
 */
export function unresolvedDocumentReferences(input: {
  path: string;
  content: string;
  oracle: DocumentFreshnessTreeOracle;
  neverTracked?: ReadonlySet<string>;
}): DocumentReference[] {
  const lines = input.content.split(/\r?\n/u);
  return extractDocumentReferences(input).filter(
    (reference) =>
      !documentReferenceResolved(reference, input.oracle) &&
      !(
        (reference.kind !== "markdown_link" || linkLeadsOutside(reference, input.oracle)) &&
        input.neverTracked?.has(reference.target) === true
      ) &&
      !isHistoricalReferenceLine(lines[reference.line - 1] ?? ""),
  );
}
