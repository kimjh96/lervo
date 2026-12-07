// ADR-0754: a freshness request over its bound, split by changed path into pages that each carry
// whole evidence. Every page repeats the document window, the finding's reasons, and the related
// documents; each changed or deleted path, with its replacements, is on exactly one page.
import {
  DOCUMENT_FRESHNESS_EXPLANATION_BYTES,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessPolicy,
} from "@lervo/repository-knowledge";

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

function pageOf(
  bundle: FreshnessEvidenceBundleV1,
  units: readonly PathUnit[],
  page: { number: number; count: number },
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

/**
 * The requests `bundle` is asked over within `bound` request bytes: the bundle itself when it
 * fits, else pages filled in path order. Null when one path's whole evidence alone does not fit
 * a page, or when the bundle has no path to split by.
 */
export function freshnessRequestPages(
  bundle: FreshnessEvidenceBundleV1,
  bound: number,
): FreshnessEvidenceBundleV1[] | null {
  if (freshnessGenerationRequestBytes(bundle) <= bound) return [bundle];
  const units = pathUnits(bundle);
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
