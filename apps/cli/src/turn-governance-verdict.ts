// ADR-0852, section 5, as ADR-0874 amends it: which canon governs a turn's edits, and which of it
// the turn missed. Only a canonical source the turn's own queries or prepared context selected
// governs, and only when it names the path itself (ADR-1132): one that names a folder above it says
// where the path is, and one no query selected does not govern the turn. A governing source is
// missed when no call of the turn showed the model its text, or its part that names the path,
// before the turn first edited that path. A source whose text could not be compared with what calls
// returned is unknown unless it was shown in time, and so is one a call showed only inside other
// text or cut short. A point where the turn may have written the path without proof, or any path,
// ends the stretch a read is proven early in: a read after it and before the proven edit is
// unknown, since the edit may already have happened. A pure decision: the caller reads the index,
// the turn's steps, and its query runs.
import { resolve } from "node:path";

import {
  documentsNamingFile,
  governingDocumentsFor,
  type GoverningIndex,
} from "@lervo/repository-knowledge";

import type { CheckoutChange } from "./terminal-turn-changes.js";
import type { TurnQueryRuns } from "./knowledge-query-answered.js";
import type { TurnFileSteps } from "./terminal-turn-reads.js";

export interface TurnGovernanceVerdict {
  /** Changed paths, other than Markdown, that some governing document names. */
  readonly namedChanges: readonly string[];
  /** Of those, the ones a selected source names itself. */
  readonly governedChanges: readonly string[];
  /** Selected canonical sources that name a changed path itself, sorted. */
  readonly governing: readonly string[];
  /**
   * Governing sources proven not read before the first edit of a path they name. Null when none is
   * proven missed but some read is unknown: the steps were not read, the source's text could not
   * be compared with what calls returned, a call showed it only inside other text or cut short, or
   * the read came after a point where the path, or any path, may have been written.
   */
  readonly missed: readonly string[] | null;
  readonly query: TurnQueryRuns;
}

export function turnGovernanceVerdict(input: {
  index: GoverningIndex;
  /** The paths the turn wrote in each checkout whose changes are told. */
  told: readonly CheckoutChange[];
  /** Sources the turn's queries or prepared context selected, repository-relative. */
  selectedPaths: readonly string[];
  steps: TurnFileSteps;
  query: TurnQueryRuns;
  /** Every checkout the turn worked in; a source read in any of them was read. */
  checkouts: readonly string[];
}): TurnGovernanceVerdict {
  const changed = new Set(input.told.flatMap((change) => change.paths));
  const selected = new Set(input.selectedPaths);
  const namedChanges: string[] = [];
  const governedChanges: string[] = [];
  // Each governed change with the selected sources that name it.
  const governedBy = new Map<string, string[]>();
  for (const path of changed) {
    if (/\.mdx?$/iu.test(path)) continue;
    const documents = governingDocumentsFor(input.index, path);
    if (documents.length === 0) continue;
    namedChanges.push(path);
    const governing = documentsNamingFile(input.index, path).filter((document) =>
      selected.has(document),
    );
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
        : missedSources(governedBy, input.told, changed, input.steps, input.checkouts),
    query: input.query,
  };
}

/**
 * A governing source the turn edited itself is not missed. An edit no file tool proves, such as one
 * a shell command made, is taken as the turn's last step. A read before the first point where the
 * path, or any path, may have been written is proven early; a read between that point and the
 * edit is unknown, and so is a source shown before the edit only inside other text or cut short.
 */
function missedSources(
  governedBy: ReadonlyMap<string, readonly string[]>,
  told: readonly CheckoutChange[],
  changed: ReadonlySet<string>,
  observed: Extract<TurnFileSteps, { status: "observed" }>,
  checkouts: readonly string[],
): string[] | null {
  const { steps } = observed;
  const unjudged = new Set(observed.unjudged.map((path) => resolve(path)));
  const firstRead = new Map<string, number>();
  const firstMayRead = new Map<string, number>();
  const firstWrite = new Map<string, number>();
  const firstMayWrite = new Map<string, number>();
  let firstUnbounded = steps.length;
  steps.forEach((step, position) => {
    if (step.kind === "unbounded_write") {
      firstUnbounded = Math.min(firstUnbounded, position);
      return;
    }
    const first = {
      read: firstRead,
      part_read: firstRead,
      possible_read: firstMayRead,
      possible_part_read: firstMayRead,
      write: firstWrite,
      unproven_write: firstMayWrite,
    }[step.kind];
    const shown =
      "paths" in step
        ? step.paths.map((path) => resolve(path))
        : [partKey(resolve(step.source), step.names)];
    for (const key of shown) if (!first.has(key)) first.set(key, position);
  });
  const missed = new Set<string>();
  let unknown = false;
  for (const [path, sources] of governedBy) {
    // The same path written in two checkouts is one change, made when the first was written.
    const written = told
      .filter((change) => change.paths.includes(path))
      .map((change) => resolve(change.checkout, path));
    const edited = firstOf(firstWrite, written) ?? steps.length;
    const mayHaveEdited = Math.min(
      edited,
      firstUnbounded,
      firstOf(firstMayWrite, written) ?? edited,
    );
    for (const source of sources) {
      if (changed.has(source)) continue;
      const copies = checkouts.map((checkout) => resolve(checkout, source));
      const readings = copies.flatMap((copy) => [copy, partKey(copy, path)]);
      const read = firstOf(firstRead, readings);
      if (read !== undefined && read < mayHaveEdited) continue;
      const mayRead = Math.min(read ?? edited, firstOf(firstMayRead, readings) ?? edited);
      if (copies.some((copy) => unjudged.has(copy)) || mayRead < edited) unknown = true;
      else missed.add(source);
    }
  }
  return missed.size === 0 && unknown ? null : [...missed].sort();
}

/** One source's part that names one changed path; no path holds a line break. */
const partKey = (source: string, names: string): string => `${source}\n${names}`;

/** The first position any of `paths` has in `positions`. */
function firstOf(
  positions: ReadonlyMap<string, number>,
  paths: readonly string[],
): number | undefined {
  const found = paths.flatMap((path) => positions.get(path) ?? []);
  return found.length === 0 ? undefined : Math.min(...found);
}
