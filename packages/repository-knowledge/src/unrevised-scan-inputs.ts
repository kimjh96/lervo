import { resolve } from "node:path";

import { fileStamp } from "./file-stamp.js";
import { canonicalJson, sha256 } from "./integrity.js";
import { compileKnowledgeScannerExclusion } from "./knowledge-intake-policy.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { RepositoryScanObservations } from "./scan-observations.js";
import { walkRepositoryScanTree, type ScanWalkStep } from "./scan-walk.js";

/**
 * What a scan reads inside `leftOut`, the paths a repository revision does not cover, as one digest
 * (ADR-0923). It differs after any write to a file there and after one came or went. Null when it
 * could not be told, which vouches for nothing.
 *
 * A file that Git ignores inside such a folder counts too, though the scan skips it: asking Git
 * would cost a process on every look, and one write too many seen only makes a record look earlier.
 */
export async function unrevisedScanInputsDigest(
  repositoryRoot: string,
  leftOut: readonly string[],
): Promise<string | null> {
  if (leftOut.length === 0) return inputsDigest([]);
  try {
    const root = resolve(repositoryRoot);
    const policy = await loadRepositoryKnowledgePolicy(root);
    const excluded = compileKnowledgeScannerExclusion(policy);
    const looked = leftOut.filter((path) => !excluded(path));
    if (looked.length === 0) return inputsDigest([]);
    const within = (path: string) =>
      looked.some((left) => path === left || path.startsWith(`${left}/`));
    const leadsTo = (path: string) => looked.some((left) => left.startsWith(`${path}/`));
    const { steps, passedFileLimit } = await walkRepositoryScanTree({
      root,
      observations: new RepositoryScanObservations(Date.now),
      excluded,
      ignored: (path) => !within(path) && !leadsTo(path),
      maxFiles: policy.limits.maxFiles,
    });
    if (passedFileLimit) return null;
    const inputs: string[][] = [];
    for (const step of steps) {
      // What a listing names is a step of its own, and the scan reads nothing else of a folder.
      if (step.kind === "listing") continue;
      const path = stepPath(root, step);
      if (path !== null && !within(path)) continue;
      const seen = observedInput(step);
      if (path === null || seen === null) return null;
      inputs.push([step.kind, path, seen]);
    }
    return inputsDigest(inputs);
  } catch {
    return null;
  }
}

function inputsDigest(inputs: string[][]): string {
  return sha256(canonicalJson(inputs));
}

type ReadStep = Exclude<ScanWalkStep, { kind: "listing" }>;

/** The repository path a step is about; null for a failure, which names none. */
function stepPath(root: string, step: ReadStep): string | null {
  switch (step.kind) {
    case "failure":
      return null;
    case "nested_working_tree":
      return step.absolute.slice(root.length + 1);
    default:
      return step.path;
  }
}

/** What the walk saw of an input; null when it could not look. */
function observedInput(step: ReadStep): string | null {
  if (step.kind !== "file") return "";
  return step.stat.kind === "observed" ? fileStamp(step.stat.stats) : null;
}
