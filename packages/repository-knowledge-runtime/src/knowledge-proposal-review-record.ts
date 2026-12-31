// How the last review of overtaken document proposals went (ADR-1181), kept beside the store view.
// A review that failed leaves its proposals held, so its failure is said where their number is.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { canonicalJson } from "@lervo/repository-knowledge";

import { reviewOvertakenDocumentProposals } from "./knowledge-proposal-overtaken.js";
import type { KnowledgeStoreViewLocation } from "./knowledge-store-view-location.js";

const REVIEW_FILE = "proposal-review.json";
const REVIEW_UNREADABLE = "knowledge_proposal_review_unreadable";
/** The code of a review whose failure carried none. */
const UNNAMED_FAILURE = "knowledge_proposal_review_failed";

export interface OvertakenProposalReviewRecord {
  schemaVersion: 1;
  at: string;
  ended: number;
  carried: number;
  /** Proposals whose judgment failed; each stays held and is judged again. */
  failed: number;
  /** The code of the newest failure, or null. */
  failureCode: string | null;
}

export type OvertakenProposalReviewRead =
  | { status: "none" }
  | { status: "read"; review: OvertakenProposalReviewRecord }
  | { status: "unreadable"; code: typeof REVIEW_UNREADABLE };

type ViewPlace = Pick<KnowledgeStoreViewLocation, "registrationPath">;

const reviewPath = (location: ViewPlace) => join(dirname(location.registrationPath), REVIEW_FILE);

function validReview(value: unknown): value is OvertakenProposalReviewRecord {
  const { schemaVersion, at, ended, carried, failed, failureCode } = (value ?? {}) as Record<
    string,
    unknown
  >;
  return (
    schemaVersion === 1 &&
    typeof at === "string" &&
    [ended, carried, failed].every(Number.isSafeInteger) &&
    (failureCode === null || typeof failureCode === "string")
  );
}

export async function readOvertakenProposalReview(
  location: ViewPlace,
): Promise<OvertakenProposalReviewRead> {
  const unreadable = { status: "unreadable", code: REVIEW_UNREADABLE } as const;
  try {
    const value: unknown = JSON.parse(await readFile(reviewPath(location), "utf8"));
    return validReview(value) ? { status: "read", review: value } : unreadable;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { status: "none" } : unreadable;
  }
}

/**
 * Reviews the overtaken proposals of the view's checkout and keeps how it went. A review that
 * cannot run is kept with its code and does not stop the convergence turn it is part of.
 */
export async function reviewAndRecordOvertakenProposals(
  location: KnowledgeStoreViewLocation,
  storage: KnowledgeStoreStorage,
  now: Date,
): Promise<OvertakenProposalReviewRecord> {
  const outcome = await reviewOvertakenDocumentProposals(storage, location.checkoutRoot, now).catch(
    (error: unknown) => ({ ended: 0, carried: 0, failures: [error] }),
  );
  const code = (outcome.failures.at(-1) as { code?: unknown } | undefined)?.code;
  const review: OvertakenProposalReviewRecord = {
    schemaVersion: 1,
    at: now.toISOString(),
    ended: outcome.ended,
    carried: outcome.carried,
    failed: outcome.failures.length,
    failureCode:
      outcome.failures.length === 0 ? null : typeof code === "string" ? code : UNNAMED_FAILURE,
  };
  const path = reviewPath(location);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, `${canonicalJson(review)}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
  return review;
}
