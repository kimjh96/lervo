import { resolve } from "node:path";

import { fileStamp } from "./file-stamp.js";
import { canonicalJson, sha256 } from "./integrity.js";
import { compileKnowledgeScannerExclusion } from "./knowledge-intake-policy.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { RepositoryScanObservations } from "./scan-observations.js";
import { walkRepositoryScanTree } from "./scan-walk.js";
import { observedStat } from "./scanner-intake.js";

/** Paths a repository revision does not cover, as its capture names them. */
export interface PathsOutsideRevision {
  paths: readonly string[];
  /** The untracked paths inside them that Git ignores, which a scan skips; a folder ends in `/`. */
  ignored: readonly string[];
}

/**
 * What a scan reads inside `leftOut`, the paths a repository revision does not cover, as one digest
 * (ADR-0923). It differs after any write to a file there and after one came or went. Rejects with
 * the failure that kept it from being told, as a scan of the same files would.
 */
export async function unrevisedScanInputsDigest(
  repositoryRoot: string,
  leftOut: PathsOutsideRevision,
): Promise<string> {
  if (leftOut.paths.length === 0) return inputsDigest([]);
  const root = resolve(repositoryRoot);
  const policy = await loadRepositoryKnowledgePolicy(root);
  const excluded = compileKnowledgeScannerExclusion(policy);
  const looked = leftOut.paths.filter((path) => !excluded(path));
  if (looked.length === 0) return inputsDigest([]);
  const within = (path: string) =>
    looked.some((left) => path === left || path.startsWith(`${left}/`));
  const gitIgnored = new Set(leftOut.ignored);
  const leadsTo = (path: string) => looked.some((left) => left.startsWith(`${path}/`));
  const { steps } = await walkRepositoryScanTree({
    root,
    observations: new RepositoryScanObservations(Date.now),
    excluded,
    ignored: (path) =>
      within(path) ? gitIgnored.has(path) || gitIgnored.has(`${path}/`) : !leadsTo(path),
    maxFiles: policy.limits.maxFiles,
  });
  const inputs: string[][] = [];
  for (const step of steps) {
    if (step.kind === "failure") throw step.error;
    // What a listing names is a step of its own, and the scan reads nothing else of a folder.
    if (step.kind === "listing") continue;
    const path =
      step.kind === "nested_working_tree" ? step.absolute.slice(root.length + 1) : step.path;
    if (!within(path)) continue;
    // Past the file limit the walk leaves a file it did not look at, which ends this as it ends a scan.
    const stamp = step.kind === "file" ? fileStamp(observedStat(path, step.stat).stats) : "";
    inputs.push([step.kind, path, stamp]);
  }
  return inputsDigest(inputs);
}

function inputsDigest(inputs: string[][]): string {
  return sha256(canonicalJson(inputs));
}
