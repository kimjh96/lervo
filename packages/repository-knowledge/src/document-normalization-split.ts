// Which parts of a split still belong to their source. A split writes parts of one document as new
// files beside a rewritten source, so the parts say something only while the source leaves it to
// them. Pure: the caller reads the records and the source's text.
import { posix } from "node:path";

import { parse } from "yaml";

import { sha256 } from "./integrity.js";

export interface DocumentNormalizationSplit {
  sourcePath: string;
  /** The hash of the text the split was made of; `null` when the record names none. */
  sourceContentHash: string | null;
  /** The hash the split gave its source; `null` when the split left no file there. */
  sourceOutputHash: string | null;
  /** Every output that is not the source. */
  partPaths: string[];
}

/** The split a normalization record describes, or `null` for a record that wrote no other file. */
export function documentNormalizationSplit(text: string): DocumentNormalizationSplit | null {
  let record: { sourcePath?: unknown; sourceContentHash?: unknown; outputs?: unknown } | null;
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
    sourceContentHash:
      typeof record.sourceContentHash === "string" ? record.sourceContentHash : null,
    sourceOutputHash: outputs.find((output) => output.path === sourcePath)?.contentHash ?? null,
    partPaths,
  };
}

/**
 * What a text can call a part by: its file name, or its folder when the source is not in it, plain
 * or percent-encoded. A link's form does not matter, nor whether the name is a link at all.
 */
export function splitPartNames(split: DocumentNormalizationSplit): Set<string> {
  const home = posix.dirname(split.sourcePath);
  const names = split.partPaths.flatMap((part) => {
    const folder = posix.relative(home, posix.dirname(part)).replace(/^(?:\.\.\/)+/u, "");
    return [posix.basename(part), ...(folder === "" || folder === ".." ? [] : [`${folder}/`])];
  });
  return new Set(names.flatMap((name) => [name, encodeURI(name)]));
}

/**
 * Whether `text`, as the split's source, leaves something to the parts: it is what the split wrote
 * there, or it names a part. Then the parts may be the only copy of what they say. `null` is no
 * file, as a split that removed its source left it.
 */
export function splitHeldBy(split: DocumentNormalizationSplit, text: string | null): boolean {
  if (text === null) return split.sourceOutputHash === null;
  if (sha256(text) === split.sourceOutputHash) return true;
  return [...splitPartNames(split)].some((name) => text.includes(name));
}

/**
 * The paths among `parts` that no split holds any more: `held` is false for every split that wrote
 * the path. A part can be the source of a split of its own, so a part let go lets go of its own
 * parts too.
 */
export function partsOfUndoneSplits(input: {
  splits: readonly DocumentNormalizationSplit[];
  parts: ReadonlySet<string>;
  held: (split: DocumentNormalizationSplit) => boolean;
}): Set<string> {
  const undone = new Set<string>();
  for (;;) {
    const held = new Set(
      input.splits
        .filter((split) => !undone.has(split.sourcePath) && input.held(split))
        .flatMap((split) => split.partPaths),
    );
    const next = input.splits
      .flatMap((split) => split.partPaths)
      .filter((path) => input.parts.has(path) && !held.has(path) && !undone.has(path));
    if (next.length === 0) return undone;
    for (const path of next) undone.add(path);
  }
}
