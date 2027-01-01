import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { documentFreshnessAssessmentStatePath } from "./document-freshness-assessment-store.js";
import { documentRouteClassificationStatePath } from "./document-route-classification-store.js";
import { documentRouteClassificationViolationStatePath } from "./document-route-classification-violations.js";
import { canonicalJson, sha256 } from "./integrity.js";

/** Where Lervo keeps what was judged of the documents of a checkout, outside its revision. */
const RECORDED_JUDGMENT_PATHS = [
  documentFreshnessAssessmentStatePath,
  documentRouteClassificationStatePath,
  documentRouteClassificationViolationStatePath,
] as const;

/**
 * The recorded judgments that a lint and a layout plan read, as one digest (ADR-1177). A verdict or
 * a review that arrives changes their answer for the same files, and so changes this. A file that
 * cannot be read counts as its error code, and one that is no regular file as such: its readers
 * then answer without it, and answer again once it can be read.
 */
export async function recordedJudgmentsDigest(repositoryRoot: string): Promise<string> {
  const held = await Promise.all(
    RECORDED_JUDGMENT_PATHS.map(async (path) => {
      try {
        const file = resolve(repositoryRoot, path);
        if (!(await lstat(file)).isFile()) return { path, unread: "not_a_regular_file" };
        return { path, contentHash: sha256(await readFile(file)) };
      } catch (error) {
        return { path, unread: (error as NodeJS.ErrnoException).code ?? "unknown" };
      }
    }),
  );
  return sha256(canonicalJson(held));
}
