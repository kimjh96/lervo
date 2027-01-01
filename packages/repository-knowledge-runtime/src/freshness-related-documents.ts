// The documents that may help to correct a stale one: those its finding cites, and those that name
// what replaced a changed path (ADR-0463, ADR-0716).
import { nodePath, sha256, type DocumentFreshnessFindingV1 } from "@lervo/repository-knowledge";

import { freshnessBlob, freshnessExcerpt, freshnessGitOrEmpty } from "./freshness-git-evidence.js";

const MAXIMUM_RELATED_DOCUMENTS = 3;
/** The documents asked for each replacement path that they mention. */
const MAXIMUM_CANDIDATES_PER_REPLACEMENT = 8;
const MAXIMUM_EXCERPT_LINES = 10;

/**
 * The documents a finding cites: its successor, and the documents its ADR-0716 relation
 * suspicions name, such as the superseding record.
 */
function relatedPaths(finding: DocumentFreshnessFindingV1): string[] {
  const paths = finding.supersededBy === null ? [] : [finding.supersededBy];
  for (const suspicion of finding.suspicions ?? [])
    for (const path of [nodePath(suspicion.target) ?? suspicion.target, suspicion.via])
      if (path !== null && /\.mdx?$/iu.test(path) && !paths.includes(path)) paths.push(path);
  return paths;
}

/** Related documents, best first: those the finding cites, then those that name a replacement. */
async function relatedCandidates(
  root: string,
  finding: DocumentFreshnessFindingV1,
  replacementPaths: ReadonlySet<string>,
  isEvidence: (path: string) => boolean,
): Promise<Array<{ path: string; needle: string }>> {
  const candidates = relatedPaths(finding).map((path) => ({ path, needle: finding.documentPath }));
  for (const needle of [...replacementPaths].sort()) {
    const output = await freshnessGitOrEmpty(root, [
      "grep",
      "-l",
      "-I",
      "-F",
      "-e",
      needle,
      "HEAD",
      "--",
      "*.md",
    ]);
    const found = output.split("\n").flatMap((line) => line.match(/^HEAD:(.+)$/u)?.[1] ?? []);
    for (const path of found.filter(isEvidence).slice(0, MAXIMUM_CANDIDATES_PER_REPLACEMENT))
      candidates.push({ path, needle });
  }
  return candidates;
}

/** The first related documents whose excerpts `addEvidence` takes, at most three. */
export async function freshnessRelatedDocuments(
  root: string,
  finding: DocumentFreshnessFindingV1,
  replacementPaths: ReadonlySet<string>,
  isEvidence: (path: string) => boolean,
  addEvidence: (path: string, hash: string, text: string) => boolean,
): Promise<Array<{ path: string; hash: string; excerpt: string }>> {
  const related: Array<{ path: string; hash: string; excerpt: string }> = [];
  for (const { path, needle } of await relatedCandidates(
    root,
    finding,
    replacementPaths,
    isEvidence,
  )) {
    if (related.length >= MAXIMUM_RELATED_DOCUMENTS) break;
    if (path === finding.documentPath || related.some((item) => item.path === path)) continue;
    const bytes = await freshnessBlob(root, finding.currentRevision, path);
    if (bytes === null) continue;
    const excerpt = freshnessExcerpt(bytes.toString("utf8"), [needle])
      .slice(0, MAXIMUM_EXCERPT_LINES)
      .join("\n");
    const hash = sha256(bytes);
    if (addEvidence(path, hash, `${path}\n${excerpt}`)) related.push({ path, hash, excerpt });
  }
  return related;
}
