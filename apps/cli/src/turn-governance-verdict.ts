// ADR-0852, section 5: which canon governs a turn's edits, and which of it the turn missed. Only a
// canonical source the turn's own queries or prepared context selected governs; one that merely
// names an edited path does not. A governing source is missed when the turn did not read it through
// a file tool before it first edited the path it names, and made no call before that edit whose
// reads are unobserved; after such a call, the read is unknown. A pure decision: the caller reads
// the index, the turn's steps, and its query runs.
import { resolve } from "node:path";

import { governingDocumentsFor, type GoverningIndex } from "@lervo/repository-knowledge";

import type { TurnQueryRuns } from "./knowledge-query-answered.js";
import type { TurnFileSteps } from "./terminal-turn-reads.js";

export interface TurnGovernanceVerdict {
  /** Changed paths, other than Markdown, that some canonical document names. */
  readonly namedChanges: readonly string[];
  /** Of those, the ones a selected source names. */
  readonly governedChanges: readonly string[];
  /** Selected canonical sources that name a changed path, sorted. */
  readonly governing: readonly string[];
  /**
   * Governing sources proven not read before the first edit of a path they name. Null when none is
   * proven missed but some read is unknown: the steps were not read, or a call whose reads are
   * unobserved came before the edit.
   */
  readonly missed: readonly string[] | null;
  readonly query: TurnQueryRuns;
}

export function turnGovernanceVerdict(input: {
  index: GoverningIndex;
  changedPaths: readonly string[];
  /** Sources the turn's queries or prepared context selected, repository-relative. */
  selectedPaths: readonly string[];
  steps: TurnFileSteps;
  query: TurnQueryRuns;
  /** The checkout the turn's paths resolve against. */
  checkout: string;
}): TurnGovernanceVerdict {
  const changed = new Set(input.changedPaths);
  const selected = new Set(input.selectedPaths);
  const namedChanges: string[] = [];
  const governedChanges: string[] = [];
  // Each governed change with the selected sources that name it.
  const governedBy = new Map<string, string[]>();
  for (const path of input.changedPaths) {
    if (/\.mdx?$/iu.test(path)) continue;
    const documents = governingDocumentsFor(input.index, path);
    if (documents.length === 0) continue;
    namedChanges.push(path);
    const governing = documents.filter((document) => selected.has(document));
    if (governing.length === 0) continue;
    governedChanges.push(path);
    governedBy.set(path, governing);
  }
  const governing = [...new Set([...governedBy.values()].flat())].sort();
  return {
    namedChanges,
    governedChanges,
    governing,
    missed:
      input.steps.status === "unknown"
        ? null
        : missedSources(governedBy, changed, input.steps.steps, input.checkout),
    query: input.query,
  };
}

/**
 * A governing source the turn edited itself is not missed. An edit no file tool shows, such as one
 * a shell command made, is taken as the turn's last step, so any read in the turn comes before it.
 */
function missedSources(
  governedBy: ReadonlyMap<string, readonly string[]>,
  changed: ReadonlySet<string>,
  steps: Extract<TurnFileSteps, { status: "observed" }>["steps"],
  checkout: string,
): string[] | null {
  const firstRead = new Map<string, number>();
  const firstWrite = new Map<string, number>();
  let firstUnobserved = steps.length;
  steps.forEach((step, position) => {
    if (step.kind === "unobserved") {
      firstUnobserved = Math.min(firstUnobserved, position);
      return;
    }
    const first = step.kind === "read" ? firstRead : firstWrite;
    for (const path of step.paths) {
      const absolute = resolve(path);
      if (!first.has(absolute)) first.set(absolute, position);
    }
  });
  const missed = new Set<string>();
  let unknown = false;
  for (const [path, sources] of governedBy) {
    const edited = firstWrite.get(resolve(checkout, path)) ?? steps.length;
    for (const source of sources) {
      if (changed.has(source)) continue;
      const read = firstRead.get(resolve(checkout, source));
      if (read !== undefined && read < edited) continue;
      if (firstUnobserved < edited) unknown = true;
      else missed.add(source);
    }
  }
  return missed.size === 0 && unknown ? null : [...missed].sort();
}
