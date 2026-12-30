// What a freshness question says of a path that is gone (ADR-0463): what removed it, and what stands
// in its place now.
import { sha256, type DocumentFreshnessFindingV1 } from "@lervo/repository-knowledge";

import type { FreshnessEvidenceBundleV1 } from "./freshness-evidence-bundle.js";
import { freshnessBlob, freshnessDeletedPath, freshnessExcerpt } from "./freshness-git-evidence.js";
import {
  FRESHNESS_MAXIMUM_REPLACEMENTS,
  freshnessBasenameReplacements,
  freshnessSymbolReplacements,
} from "./freshness-replacement-search.js";

type DeletedPath = FreshnessEvidenceBundleV1["deletedPaths"][number];

/** The entry of a removed or renamed path, with every path `addEvidence` took in its place. */
export async function deletedPathEvidence(input: {
  root: string;
  finding: DocumentFreshnessFindingV1;
  change: { path: string; renamedTo: string | null };
  /** The symbols the document attaches to the path. */
  symbols: readonly string[];
  isFound(path: string): boolean;
  addEvidence(path: string, hash: string, text: string, maximumBytes: number): boolean;
  /** The bytes left now for the removal itself, and for one replacement. */
  ownBytes(): number;
  replacementBytes(): number;
}): Promise<{ entry: DeletedPath; replacementPaths: string[] }> {
  const { root, finding, change, symbols, isFound, addEvidence } = input;
  const { deletedIn, lastRevision, hash } = await freshnessDeletedPath(
    root,
    change.path,
    finding.verifiedRevision,
  );
  addEvidence(
    change.path,
    hash,
    `${change.path} no longer exists at ${finding.currentRevision}${deletedIn === "" ? "" : `; deleted in ${deletedIn}`}.`,
    input.ownBytes(),
  );
  const replacements: DeletedPath["replacements"] = [];
  // Each replacement carries a bounded excerpt of its current bytes, the text factual tokens
  // are matched against, around the symbols the document attached to the deleted path.
  const pushReplacement = async (path: string, reason: string) => {
    if (replacements.some((item) => item.path === path)) return;
    const bytes = await freshnessBlob(root, finding.currentRevision, path);
    if (bytes === null) return;
    const contentHash = sha256(bytes);
    const excerpt = freshnessExcerpt(bytes.toString("utf8"), symbols).join("\n");
    if (addEvidence(path, contentHash, `${path}\n${excerpt}`, input.replacementBytes()))
      replacements.push({ path, hash: contentHash, reason, excerpt });
  };
  if (change.renamedTo !== null) await pushReplacement(change.renamedTo, "git_rename");
  for (const hit of await freshnessSymbolReplacements(root, symbols, isFound))
    await pushReplacement(hit.path, "symbol_definition");
  // Git already says where a renamed file went: others of its name would only fill the request.
  if (change.renamedTo === null)
    for (const path of await freshnessBasenameReplacements(root, change.path, isFound))
      await pushReplacement(path, "same_basename");
  return {
    entry: {
      path: change.path,
      lastRevision,
      deletedInCommit: deletedIn === "" ? null : deletedIn,
      replacements: replacements.slice(0, FRESHNESS_MAXIMUM_REPLACEMENTS),
    },
    replacementPaths: replacements.map(({ path }) => path),
  };
}
