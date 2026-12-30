// ADR-0754: a freshness request over its bound, split by changed path into pages that each carry
// whole evidence. Every page repeats the document window, the finding's reasons, and the related
// documents; each changed or deleted path, with its replacements, is on exactly one page. ADR-0780:
// when no such split fits, the document window is split into parts of whole sections instead, and
// each part goes with every path whose evidence fits beside it. ADR-0790: a path whose diff fits no
// page alone is cut into pieces of its hunks, each on its own page.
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
import { freshnessListingBeside } from "./freshness-directory-listing.js";
import { freshnessDiffPieces } from "./freshness-diff-pieces.js";
import type { FreshnessEvidenceBundleV1 } from "./freshness-evidence-bundle.js";
import { freshnessGenerationRequestBytes } from "./freshness-generation.js";

/** The parts of a request one part of a split document may take, the largest first. */
const DOCUMENT_PART_DIVISORS = [2, 4, 8] as const;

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
    ...(bundle.removedNames ?? []).map((item) => item.heldIn),
    ...bundle.directories.flatMap(({ path, listing }) => (listing === undefined ? [] : [path])),
    ...units.flatMap((unit) => [...unit.evidencePaths]),
  ]);
  const changedPaths = units.flatMap((unit) => unit.changed);
  const evidence = bundle.evidence.filter((item) => paths.has(item.path));
  return {
    ...bundle,
    changedPaths,
    deletedPaths: units.flatMap((unit) => unit.deleted),
    evidence,
    coverage: pageCoverage(bundle, changedPaths, evidence),
    page,
  };
}

/**
 * A page's coverage, read as the bundle's is (`bundleCoverage`) over the page's own paths and
 * evidence: the directories and removed names every page repeats keep what they lack, also when
 * another question's evidence stands at the same path.
 */
function pageCoverage(
  { coverage, withoutEvidence }: FreshnessEvidenceBundleV1,
  changedPaths: FreshnessEvidenceBundleV1["changedPaths"],
  evidence: FreshnessEvidenceBundleV1["evidence"],
): FreshnessEvidenceBundleV1["coverage"] {
  const { paths = [], names = [] } = withoutEvidence ?? {};
  const uncovered =
    names.length > 0 ||
    changedPaths.some((change) => paths.includes(change.renamedTo ?? change.path));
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

/** The lines of a unit's diff: no unit is cut into more pieces than that. */
const diffLines = (unit: PathUnit) =>
  unit.changed.reduce((sum, change) => sum + (change.diff ?? "").split("\n").length, 0);

/** The most pages `units` can make: one per unit, or one per diff line of a unit cut in pieces. */
const mostPages = (units: readonly PathUnit[]) =>
  units.reduce((sum, unit) => sum + Math.max(1, diffLines(unit)), 0);

/**
 * ADR-0790: `unit` as pieces of its one diff that each `fits` alone, every piece with the unit's
 * deleted entries. Null when the unit has no diff to cut, or one row of it does not fit.
 */
function pathPieces(unit: PathUnit, fits: (piece: PathUnit) => boolean): PathUnit[] | null {
  const [change] = unit.changed;
  if (unit.changed.length !== 1 || change === undefined || change.diff === null) return null;
  const piece = (diff: string, diffPart: PageNumber): PathUnit => ({
    ...unit,
    changed: [{ ...change, diff, diffPart }],
  });
  // Measured with the largest part number it could carry, as pages are.
  const widest = { number: diffLines(unit), count: diffLines(unit) };
  const pieces = freshnessDiffPieces(change.diff, (diff) => fits(piece(diff, widest)));
  if (pieces === null || pieces.length < 2) return null;
  return pieces.map((diff, index) => piece(diff, { number: index + 1, count: pieces.length }));
}

/**
 * Pages of the bundle's paths, each with the whole document window; null unless two or more. A
 * path that fits no page alone is cut into pieces, each on its own page (ADR-0790).
 */
function pathPages(
  bundle: FreshnessEvidenceBundleV1,
  units: readonly PathUnit[],
  bound: number,
): FreshnessEvidenceBundleV1[] | null {
  // Measured with the largest page number it could carry, so numbering never pushes it over.
  const most = mostPages(units);
  const widest = { number: most, count: most };
  const fits = (candidate: readonly PathUnit[]) =>
    freshnessGenerationRequestBytes(pageOf(bundle, candidate, widest)) <= bound;
  const groups: PathUnit[][] = [];
  for (const unit of units) {
    const last = groups.at(-1);
    if (last !== undefined && fits([...last, unit])) last.push(unit);
    else if (fits([unit])) groups.push([unit]);
    else {
      const pieces = pathPieces(unit, (piece) => fits([piece]));
      if (pieces === null) return null;
      groups.push(...pieces.map((piece) => [piece]));
    }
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
 * every path. Parts that cannot carry every path are joined while their window stays within the
 * document's share of a request and no path that fit beside them whole would be cut, and go with
 * their paths over pages, as ADR-0754 splits them; a path over a page beside them alone goes in
 * pieces of its diff (ADR-0790). Null when one part of at most `partBytes` bytes with one row of a
 * path's diff is over the bound, or the window has one part.
 *
 * Null as well for a bundle with unresolved references: `references_resolve` passes an edit only
 * when no reference is left in the whole document, and a page that does not carry every referenced
 * line can neither edit the lines it lacks nor answer no change.
 */
function documentPages(
  bundle: FreshnessEvidenceBundleV1,
  units: readonly PathUnit[],
  bound: number,
  partBytes: number,
): FreshnessEvidenceBundleV1[] | null {
  if (bundle.unresolvedReferences.length > 0) return null;
  const parts = freshnessDocumentParts(bundle.document, partBytes);
  if (parts === null || parts.parts.length < 2) return null;
  const most = parts.parts.length * mostPages(units);
  const widest = { number: most, count: most };
  const render = (page: DocumentPage, number: PageNumber) =>
    documentPageOf(bundle, parts, page, number);
  const fits = (page: DocumentPage) =>
    freshnessGenerationRequestBytes(render(page, widest)) <= bound;
  /**
   * Whether `part` joins the held parts: their window stays within the document's share, and no
   * path that fits a page beside the held parts whole must be cut beside the joined ones.
   */
  const joins = (held: FreshnessDocumentLine[], part: readonly FreshnessDocumentLine[]) => {
    const lines = [...held, ...part];
    if (Buffer.byteLength(freshnessDocumentPartWindow(parts, lines).text, "utf8") > partBytes)
      return false;
    return units.every(
      (unit) => !fits({ lines: held, units: [unit] }) || fits({ lines, units: [unit] }),
    );
  };
  /** `lines` with its paths over pages: whole paths while they fit, else a path's pieces. */
  const split = (lines: FreshnessDocumentLine[]): DocumentPage[] | null => {
    const pages: DocumentPage[] = [];
    for (const unit of units) {
      const open = pages.at(-1);
      if (open !== undefined && fits({ lines, units: [...open.units!, unit] }))
        open.units!.push(unit);
      else if (fits({ lines, units: [unit] })) pages.push({ lines, units: [unit] });
      else {
        const pieces = pathPieces(unit, (piece) => fits({ lines, units: [piece] }));
        if (pieces === null) return null;
        pages.push(...pieces.map((piece) => ({ lines, units: [piece] })));
      }
    }
    return pages.length === 0 ? null : pages;
  };
  const pages: DocumentPage[] = [];
  // The joined parts that cannot carry every path, split once no further part joins them.
  let held: FreshnessDocumentLine[] | null = null;
  const release = () => {
    if (held === null) return true;
    const splitPages = split(held);
    held = null;
    if (splitPages === null) return false;
    pages.push(...splitPages);
    return true;
  };
  for (const part of parts.parts) {
    const last = pages.at(-1);
    const joined = last === undefined ? null : { lines: [...last.lines, ...part], units: null };
    if (held !== null && joins(held, part)) held.push(...part);
    else if (held === null && last?.units === null && fits(joined!)) last.lines = joined!.lines;
    else if (fits({ lines: part, units: null })) {
      if (!release()) return null;
      pages.push({ lines: [...part], units: null });
    } else {
      if (!release()) return null;
      held = [...part];
    }
  }
  if (!release()) return null;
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
  const directories = bundle.directories.map((directory) =>
    directory.listing === undefined
      ? directory
      : { ...directory, listing: freshnessListingBeside(directory.listing, document.text) },
  );
  return page.units === null
    ? { ...bundle, document, directories, page: number }
    : { ...pageOf(bundle, page.units, number), document, directories };
}

/**
 * The requests `bundle` is asked over within `bound` request bytes: the bundle itself when it
 * fits, else pages filled in path order, else pages of the document window's parts. Null when no
 * split fits. ADR-1134: of the part sizes, the one that takes the fewest requests, and of equals the
 * largest: a smaller part may stand beside every path where a larger one repeats itself for each.
 */
export function freshnessRequestPages(
  bundle: FreshnessEvidenceBundleV1,
  bound: number,
): FreshnessEvidenceBundleV1[] | null {
  if (freshnessGenerationRequestBytes(bundle) <= bound) return [bundle];
  const units = pathUnits(bundle);
  const whole = pathPages(bundle, units, bound);
  if (whole !== null) return whole;
  return DOCUMENT_PART_DIVISORS.map((divisor) =>
    documentPages(bundle, units, bound, Math.floor(bound / divisor)),
  ).reduce(
    (fewest, pages) =>
      pages !== null && (fewest === null || pages.length < fewest.length) ? pages : fewest,
    null,
  );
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
 * Whether `candidate` is a generated no-change whose independent review today's budget can pay a
 * page of: ADR-0791 reviews the pages today cannot pay on a later day.
 */
export function freshnessReviewDue(
  candidate: DocumentFreshnessCandidateV1,
  tokensUsed: number,
  policy: Pick<DocumentFreshnessPolicy, "maximumTokensPerCandidate" | "maximumTokensPerDay">,
): boolean {
  return (
    candidate.state === "generated" &&
    candidate.operation === "no_change_needed" &&
    tokensUsed + policy.maximumTokensPerCandidate <= policy.maximumTokensPerDay
  );
}
