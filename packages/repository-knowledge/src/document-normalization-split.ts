// Which parts of a split still belong to their source. A split writes parts of one document as new
// files beside a rewritten source, so the parts say something only while the source leaves it to
// them. Pure: the caller reads the records and the source's text.
import { parse } from "yaml";

import { sha256 } from "./integrity.js";
import { knowledgeInboundLinks } from "./knowledge-store-migration-links.js";

export interface DocumentNormalizationSplit {
  sourcePath: string;
  /** The hash the split gave its source; `null` when the split left no file there. */
  sourceOutputHash: string | null;
  /** Every output that is not the source. */
  partPaths: string[];
}

/** The split a normalization record describes, or `null` for a record that wrote no other file. */
export function documentNormalizationSplit(text: string): DocumentNormalizationSplit | null {
  let record: { sourcePath?: unknown; outputs?: unknown } | null;
  try {
    record = parse(text) as typeof record;
  } catch {
    // The normalization inspection reports a record that does not parse.
    return null;
  }
  const sourcePath = record?.sourcePath;
  if (typeof sourcePath !== "string" || !Array.isArray(record?.outputs)) return null;
  const outputs = (record.outputs as ({ path?: unknown; contentHash?: unknown } | null)[]).flatMap(
    (output) =>
      typeof output?.path === "string" && typeof output.contentHash === "string"
        ? [{ path: output.path, contentHash: output.contentHash }]
        : [],
  );
  const partPaths = outputs.map((output) => output.path).filter((path) => path !== sourcePath);
  if (partPaths.length === 0) return null;
  return {
    sourcePath,
    sourceOutputHash: outputs.find((output) => output.path === sourcePath)?.contentHash ?? null,
    partPaths,
  };
}

/**
 * What stands at a split's source now: its text, `left` when nothing shows that a commit undid the
 * split there, or `undone` when a commit removed the document the split was made of.
 */
export type SplitSourceState = { text: string } | "left" | "undone";

function splitHolds(split: DocumentNormalizationSplit, source: SplitSourceState): boolean {
  if (source === "left") return true;
  if (source === "undone") return false;
  if (sha256(source.text) === split.sourceOutputHash) return true;
  const parts = new Set(split.partPaths);
  return knowledgeInboundLinks(split.sourcePath, source.text, (path) => parts.has(path)).length > 0;
}

/**
 * The paths among `parts` that no split holds any more: every split that wrote the path has a
 * source with other text that links to none of its parts. A part can be the source of a split of
 * its own, so a part let go lets go of its own parts too.
 */
export function partsOfUndoneSplits(input: {
  splits: readonly DocumentNormalizationSplit[];
  parts: ReadonlySet<string>;
  source: (path: string) => SplitSourceState;
}): Set<string> {
  const undone = new Set<string>();
  for (;;) {
    const held = new Set(
      input.splits
        .filter((split) => !undone.has(split.sourcePath))
        .filter((split) => splitHolds(split, input.source(split.sourcePath)))
        .flatMap((split) => split.partPaths),
    );
    const next = input.splits
      .flatMap((split) => split.partPaths)
      .filter((path) => input.parts.has(path) && !held.has(path) && !undone.has(path));
    if (next.length === 0) return undone;
    for (const path of next) undone.add(path);
  }
}
