import { RENAME_DETECTION, type DocumentFreshnessFindingV1 } from "@lervo/repository-knowledge";

import { freshnessExcerpt, freshnessGitOrEmpty as git } from "./freshness-git-evidence.js";

/** `lines` without its last lines while `prefix` and the kept lines are over `maximumBytes`. */
function fitLines(prefix: string, lines: readonly string[], maximumBytes: number): string[] {
  const kept = [...lines];
  while (kept.length > 0 && Buffer.byteLength([prefix, ...kept].join("\n")) > maximumBytes)
    kept.pop();
  return kept;
}

type ChangedPath = { path: string; renamedTo: string | null };

/** A changed path's whole diff since the finding's base, or null when the finding has no base. */
export async function changedPathDiff(
  root: string,
  finding: DocumentFreshnessFindingV1,
  change: ChangedPath,
): Promise<string | null> {
  if (finding.verifiedRevision === null) return null;
  return git(root, [
    "diff",
    "--no-color",
    RENAME_DETECTION,
    "--unified=3",
    finding.verifiedRevision,
    finding.currentRevision,
    "--",
    change.path,
    ...(change.renamedTo === null ? [] : [change.renamedTo]),
  ]);
}

/** The bytes a changed path's evidence takes with its whole diff. */
export function changedPathDiffBytes(change: ChangedPath, diff: string): number {
  return Buffer.byteLength([change.renamedTo ?? change.path, diff].join("\n"));
}

/**
 * A changed path's `whole` diff when it fits `maximumBytes`; otherwise the excerpts around `symbols` in its current bytes, without their last lines while over
 * `maximumBytes`. `truncated` reports a diff or excerpt that did not fit.
 */
export function changedPathText(input: {
  whole: string | null;
  change: ChangedPath;
  currentBytes: Buffer | null;
  symbols: readonly string[];
  maximumBytes: number;
}): { diff: string | null; excerpts: string[]; truncated: boolean } {
  const { change, whole } = input;
  const current = change.renamedTo ?? change.path;
  const renamed = change.renamedTo === null ? [] : [change.renamedTo];
  if (whole !== null && changedPathDiffBytes(change, whole) <= input.maximumBytes)
    return { diff: whole, excerpts: [], truncated: false };
  const truncated = whole !== null;
  if (input.currentBytes === null) return { diff: null, excerpts: [], truncated };
  const all = freshnessExcerpt(input.currentBytes.toString("utf8"), [...input.symbols, ...renamed]);
  const excerpts = fitLines(`${current}\n`, all, input.maximumBytes);
  return { diff: null, excerpts, truncated: truncated || excerpts.length < all.length };
}
