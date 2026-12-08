// ADR-0754: a freshness request over its bound, split by changed path into pages that each carry
// whole evidence. Every page repeats the document window, the finding's reasons, and the related
// documents; each changed or deleted path, with its replacements, is on exactly one page. ADR-0780:
// when no such split fits, the document window is split into parts of whole sections instead, and
// each part goes with every path whose evidence fits beside it.
import {
  DOCUMENT_FRESHNESS_EXPLANATION_BYTES,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessPolicy,
} from "@lervo/repository-knowledge";

import {
  freshnessDocumentPartWindow,
  freshnessDocumentParts,
  type FreshnessDocumentLine,
  type FreshnessDocumentParts,
} from "./freshness-document-pages.js";
import type { FreshnessEvidenceBundleV1 } from "./freshness-evidence-bundle.js";
import { freshnessGenerationRequestBytes } from "./freshness-generation.js";

/** One connected path's entries in a bundle and the evidence paths they cite. */
interface PathUnit {
  changed: FreshnessEvidenceBundleV1["changedPaths"];
  deleted: FreshnessEvidenceBundleV1["deletedPaths"];
  evidencePaths: Set<string>;
}

/**
 * The bundle's entries grouped by connected path, in bundle order. A renamed path has both a
 * changed and a deleted entry, and they stay together.
 */
function pathUnits(bundle: FreshnessEvidenceBundleV1): PathUnit[] {
  const units = new Map<string, PathUnit>();
  const unit = (path: string) => {
    const existing = units.get(path);
    if (existing !== undefined) return existing;
    const created: PathUnit = { changed: [], deleted: [], evidencePaths: new Set() };
    units.set(path, created);
    return created;
  };
  for (const change of bundle.changedPaths) {
    const entry = unit(change.path);
    entry.changed.push(change);
    entry.evidencePaths.add(change.renamedTo ?? change.path);
  }
  for (const deleted of bundle.deletedPaths) {
    const entry = unit(deleted.path);
    entry.deleted.push(deleted);
    entry.evidencePaths.add(deleted.path);
    for (const replacement of deleted.replacements) entry.evidencePaths.add(replacement.path);
  }
  return [...units.values()];
}

type PageNumber = NonNullable<FreshnessEvidenceBundleV1["page"]>;

function pageOf(
  bundle: FreshnessEvidenceBundleV1,
  units: readonly PathUnit[],
  page: PageNumber,
): FreshnessEvidenceBundleV1 {
  const paths = new Set([
    ...bundle.relatedDocuments.map((document) => document.path),
    ...units.flatMap((unit) => [...unit.evidencePaths]),
  ]);
  const changedPaths = units.flatMap((unit) => unit.changed);
  const evidence = bundle.evidence.filter((item) => paths.has(item.path));
  return {
    ...bundle,
    changedPaths,
    deletedPaths: units.flatMap((unit) => unit.deleted),
    evidence,
    coverage: pageCoverage(bundle.coverage, changedPaths, evidence),
    page,
  };
}

/**
 * A page's coverage, read as the bundle's is (`bundleCoverage`) over the page's own paths and
 * evidence: the directories every page repeats keep their omitted count and cursor.
 */
function pageCoverage(
  coverage: FreshnessEvidenceBundleV1["coverage"],
  changedPaths: FreshnessEvidenceBundleV1["changedPaths"],
  evidence: FreshnessEvidenceBundleV1["evidence"],
): FreshnessEvidenceBundleV1["coverage"] {
  const uncovered = changedPaths.some(
    (change) => !evidence.some((item) => item.path === (change.renamedTo ?? change.path)),
  );
  return {
    ...coverage,
    status:
      coverage.status === "unavailable"
        ? "unavailable"
        : evidence.length === 0 || uncovered || coverage.omittedCount > 0
          ? "incomplete"
          : "ready",
    selectedCount: evidence.length,
  };
}

/** Pages of the bundle's paths, each with the whole document window; null unless two or more. */
function pathPages(
  bundle: FreshnessEvidenceBundleV1,
  units: readonly PathUnit[],
  bound: number,
): FreshnessEvidenceBundleV1[] | null {
  // Measured with the largest page number it could carry, so numbering never pushes it over.
  const widest = { number: units.length, count: units.length };
  const fits = (candidate: readonly PathUnit[]) =>
    freshnessGenerationRequestBytes(pageOf(bundle, candidate, widest)) <= bound;
  const groups: PathUnit[][] = [];
  for (const unit of units) {
    const last = groups.at(-1);
    if (last !== undefined && fits([...last, unit])) last.push(unit);
    else if (fits([unit])) groups.push([unit]);
    else return null;
  }
  if (groups.length < 2) return null;
  return groups.map((group, index) =>
    pageOf(bundle, group, { number: index + 1, count: groups.length }),
  );
}

/** One page of a document split: the lines of its window it carries and its paths, null for all. */
interface DocumentPage {
  lines: FreshnessDocumentLine[];
  units: PathUnit[] | null;
}

/**
 * ADR-0780: pages of the document window's parts. Consecutive parts share a page while it carries
 * every path; a part that cannot carry every path goes with its paths over pages, as ADR-0754
 * splits them. Null when one part with one path is over the bound, or the window has one part.
 *
 * Null as well for a bundle with unresolved references: `references_resolve` passes an edit only
 * when no reference is left in the whole document, and a page that does not carry every referenced
 * line can neither edit the lines it lacks nor answer no change.
 */
function documentPages(
  bundle: FreshnessEvidenceBundleV1,
  units: readonly PathUnit[],
  bound: number,
): FreshnessEvidenceBundleV1[] | null {
  if (bundle.unresolvedReferences.length > 0) return null;
  // ADR-0751: the document's share of a request is half of it.
  const parts = freshnessDocumentParts(bundle.document, Math.floor(bound / 2));
  if (parts === null || parts.parts.length < 2) return null;
  const most = parts.parts.length * Math.max(1, units.length);
  const widest = { number: most, count: most };
  const render = (page: DocumentPage, number: PageNumber) =>
    documentPageOf(bundle, parts, page, number);
  const fits = (page: DocumentPage) =>
    freshnessGenerationRequestBytes(render(page, widest)) <= bound;
  const pages: DocumentPage[] = [];
  for (const part of parts.parts) {
    const last = pages.at(-1);
    const joined = last === undefined ? null : { lines: [...last.lines, ...part], units: null };
    if (last !== undefined && last.units === null && fits(joined!)) last.lines = joined!.lines;
    else if (fits({ lines: part, units: null })) pages.push({ lines: [...part], units: null });
    else {
      const split: DocumentPage[] = [];
      for (const unit of units) {
        const open = split.at(-1);
        if (open !== undefined && fits({ lines: part, units: [...open.units!, unit] }))
          open.units!.push(unit);
        else if (fits({ lines: part, units: [unit] })) split.push({ lines: part, units: [unit] });
        else return null;
      }
      if (split.length === 0) return null;
      pages.push(...split);
    }
  }
  if (pages.length < 2) return null;
  return pages.map((page, index) => render(page, { number: index + 1, count: pages.length }));
}

function documentPageOf(
  bundle: FreshnessEvidenceBundleV1,
  parts: FreshnessDocumentParts,
  page: DocumentPage,
  number: PageNumber,
): FreshnessEvidenceBundleV1 {
  const document = {
    path: bundle.document.path,
    hash: bundle.document.hash,
    ...freshnessDocumentPartWindow(parts, page.lines),
  };
  return page.units === null
    ? { ...bundle, document, page: number }
    : { ...pageOf(bundle, page.units, number), document };
}

/**
 * The requests `bundle` is asked over within `bound` request bytes: the bundle itself when it
 * fits, else pages filled in path order, else pages of the document window's parts. Null when no
 * split fits.
 */
export function freshnessRequestPages(
  bundle: FreshnessEvidenceBundleV1,
  bound: number,
): FreshnessEvidenceBundleV1[] | null {
  if (freshnessGenerationRequestBytes(bundle) <= bound) return [bundle];
  const units = pathUnits(bundle);
  return pathPages(bundle, units, bound) ?? documentPages(bundle, units, bound);
}

/**
 * One explanation for a no-change answer given over pages: each page's own, in page order, while
 * they fit the explanation bound; the first page's alone when even two do not.
 */
export function freshnessPagedExplanation(explanations: readonly string[]): string {
  let joined = explanations[0] ?? "";
  for (const [index, explanation] of explanations.entries()) {
    if (index === 0) continue;
    const next = `${joined}\n${explanation}`;
    if (Buffer.byteLength(next, "utf8") > DOCUMENT_FRESHNESS_EXPLANATION_BYTES) break;
    joined = next;
  }
  return joined;
}

/**
 * Whether `candidate` is a generated no-change whose independent review today's budget can pay:
 * one candidate budget for each request its answer was asked over.
 */
export function freshnessReviewDue(
  candidate: DocumentFreshnessCandidateV1,
  tokensUsed: number,
  policy: Pick<DocumentFreshnessPolicy, "maximumTokensPerCandidate" | "maximumTokensPerDay">,
): boolean {
  return (
    candidate.state === "generated" &&
    candidate.operation === "no_change_needed" &&
    tokensUsed + policy.maximumTokensPerCandidate * (candidate.requestPages ?? 1) <=
      policy.maximumTokensPerDay
  );
}
