import { readFile } from "node:fs/promises";
import { posix, resolve } from "node:path";

import type { GoverningIndex } from "@lervo/repository-knowledge";

/** A Markdown document larger than this is not read at Stop; its names wait for the index. */
const MAXIMUM_DOCUMENT_BYTES = 512 * 1024;

/**
 * ADR-0862: the code paths a document this turn wrote names, which the governing index, rebuilt
 * only after tracked Markdown changes, cannot know at this Stop. A document counts when the index
 * lists it as canon or is new to the index outside a roadmap; it names a path as the full
 * repository path in inline code, or as a Markdown link that resolves to it. A document that
 * cannot be read names nothing here; the next index rebuild counts it.
 */
export async function codePathsNamedByEditedCanon(input: {
  checkoutRoot: string;
  index: GoverningIndex;
  changedPaths: readonly string[];
  codePaths: readonly string[];
}): Promise<Set<string>> {
  const canon = new Set(input.index.documents);
  const known = new Set([...canon, ...Object.keys(input.index.entries)]);
  const documents = input.changedPaths.filter(
    (path) =>
      /\.mdx?$/iu.test(path) &&
      (canon.has(path) || (!known.has(path) && !path.split("/").includes("roadmap"))),
  );
  const named = new Set<string>();
  for (const document of documents) {
    const text = await readBounded(resolve(input.checkoutRoot, document));
    if (text === null) continue;
    const linked = linkTargets(text, document);
    for (const path of input.codePaths)
      if (text.includes(`\`${path}\``) || linked.has(path)) named.add(path);
  }
  return named;
}

async function readBounded(path: string): Promise<string | null> {
  const bytes = await readFile(path).catch(() => null);
  return bytes === null || bytes.length > MAXIMUM_DOCUMENT_BYTES ? null : bytes.toString("utf8");
}

/** Pure: repository paths the document's relative Markdown links resolve to. */
export function linkTargets(text: string, document: string): Set<string> {
  const targets = new Set<string>();
  for (const match of text.matchAll(/\]\(([^)\s#?]+)(?:[#?][^)\s]*)?\)/gu)) {
    const target = match[1]!;
    if (/^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith("/")) continue;
    const path = posix.normalize(posix.join(posix.dirname(document), target));
    if (!path.startsWith("../")) targets.add(path);
  }
  return targets;
}
