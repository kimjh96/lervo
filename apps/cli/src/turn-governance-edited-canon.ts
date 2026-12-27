import { readFile } from "node:fs/promises";
import { posix, resolve } from "node:path";

import {
  documentGovernsNow,
  relationWebReadsDocument,
  relationWebTaxonomy,
  repositoryRecordRoots,
} from "@lervo/repository-knowledge";

/** A Markdown document larger than this is not read here; its names wait for the index. */
const MAXIMUM_DOCUMENT_BYTES = 512 * 1024;

/**
 * ADR-0862: the code paths a document this turn wrote names, which the governing index, rebuilt
 * only after tracked Markdown changes, cannot know yet. A document counts when its current
 * bytes govern by the index's own rule (`documentGovernsNow`) and the relation web reads it,
 * whether or not the index has read it yet; it names a path as the full repository path in inline
 * code, or as a Markdown link that resolves to it. A document that cannot be read names nothing
 * here; the next index rebuild counts it. Null when the layout or the knowledge policy of the
 * checkout cannot be read: which documents govern is then unknown, never none.
 */
export async function codePathsNamedByEditedCanon(input: {
  checkoutRoot: string;
  changedPaths: readonly string[];
  codePaths: readonly string[];
}): Promise<Set<string> | null> {
  const named = new Set<string>();
  const documents = input.changedPaths.filter(relationWebReadsDocument);
  if (documents.length === 0 || input.codePaths.length === 0) return named;
  const taxonomy = await relationWebTaxonomy(input.checkoutRoot).catch(() => null);
  if (taxonomy === null) return null;
  const recordRoots = await repositoryRecordRoots(input.checkoutRoot, taxonomy).catch(() => null);
  if (recordRoots === null) return null;
  for (const document of documents) {
    const text = await readBounded(resolve(input.checkoutRoot, document));
    if (
      text === null ||
      !documentGovernsNow({ path: document, content: text, taxonomy, recordRoots })
    )
      continue;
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
