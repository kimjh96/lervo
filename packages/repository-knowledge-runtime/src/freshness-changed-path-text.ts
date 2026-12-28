import { RENAME_DETECTION, type DocumentFreshnessFindingV1 } from "@lervo/repository-knowledge";

import { freshnessExcerpt, freshnessGitOrEmpty as git } from "./freshness-git-evidence.js";

const MAXIMUM_DIFF_BYTES = 16 * 1024;

/** `lines` without its last lines while `prefix` and the kept lines are over `maximumBytes`. */
function fitLines(prefix: string, lines: readonly string[], maximumBytes: number): string[] {
  const kept = [...lines];
  while (kept.length > 0 && Buffer.byteLength([prefix, ...kept].join("\n")) > maximumBytes)
    kept.pop();
  return kept;
}

/**
 * A changed path's diff when it fits both the per-path diff bound and `maximumBytes`; otherwise
 * the excerpts around `symbols` in its current bytes, without their last lines while over
 * `maximumBytes`. `truncated` reports a diff or excerpt that did not fit.
 */
export async function changedPathText(input: {
  root: string;
  finding: DocumentFreshnessFindingV1;
  change: { path: string; renamedTo: string | null };
  currentBytes: Buffer | null;
  symbols: readonly string[];
  maximumBytes: number;
}): Promise<{ diff: string | null; excerpts: string[]; truncated: boolean }> {
  const { finding, change } = input;
  const current = change.renamedTo ?? change.path;
  const renamed = change.renamedTo === null ? [] : [change.renamedTo];
  let truncated = false;
  if (finding.verifiedRevision !== null) {
    const raw = await git(input.root, [
      "diff",
      "--no-color",
      RENAME_DETECTION,
      "--unified=3",
      finding.verifiedRevision,
      finding.currentRevision,
      "--",
      change.path,
      ...renamed,
    ]);
    const bytes = Buffer.byteLength([current, raw].join("\n"));
    if (bytes <= MAXIMUM_DIFF_BYTES && bytes <= input.maximumBytes)
      return { diff: raw, excerpts: [], truncated: false };
    truncated = true;
  }
  if (input.currentBytes === null) return { diff: null, excerpts: [], truncated };
  const all = freshnessExcerpt(input.currentBytes.toString("utf8"), [...input.symbols, ...renamed]);
  const excerpts = fitLines(`${current}\n`, all, input.maximumBytes);
  return { diff: null, excerpts, truncated: truncated || excerpts.length < all.length };
}
