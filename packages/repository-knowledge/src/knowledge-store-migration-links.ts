// Repository documents that link to moved knowledge (migration.md "Plan" and "Cleanup pull
// request"): finding each Markdown link whose target is a moved file, and rewriting it as
// `lervo:<kind>/<item-id>` with the item's title. Pure text in and out.
import { posix } from "node:path";

import type { KnowledgeItemKind } from "./knowledge-store-ledger.js";

const LINK = /\[([^\]\n]*)\]\(([^)\s]+)\)/gu;

export interface KnowledgeLinkTarget {
  itemId: string;
  kind: KnowledgeItemKind;
  title: string | null;
}

/** The repository path a document's relative link target names, or `null` for any other link. */
export function knowledgeLinkTargetPath(document: string, target: string): string | null {
  if (/^(?:[a-z][a-z0-9+.-]*:|#|\/)/iu.test(target)) return null;
  const path = target.split("#", 1)[0]!.split("?", 1)[0]!;
  if (path === "") return null;
  let decoded: string;
  try {
    decoded = decodeURI(path);
  } catch {
    return null;
  }
  const resolved = posix.normalize(posix.join(posix.dirname(document), decoded));
  return resolved.startsWith("../") || resolved === ".." ? null : resolved.replace(/\/$/u, "");
}

/** Every link in `content` whose target resolves to a path `isMoved` accepts. */
export function knowledgeInboundLinks(
  document: string,
  content: string,
  isMoved: (path: string) => boolean,
): { target: string; targetPath: string }[] {
  const links: { target: string; targetPath: string }[] = [];
  for (const match of content.matchAll(LINK)) {
    const targetPath = knowledgeLinkTargetPath(document, match[2]!);
    if (targetPath !== null && isMoved(targetPath)) links.push({ target: match[2]!, targetPath });
  }
  return links;
}

/**
 * Rewrites every link to a moved item as its text followed by `` `lervo:<kind>/<item-id>` `` and
 * the item's title when the text does not already say it. Other bytes stay as they are.
 */
export function rewriteKnowledgeLinks(
  document: string,
  content: string,
  targets: ReadonlyMap<string, KnowledgeLinkTarget>,
): string {
  return content.replace(LINK, (whole, text: string, target: string) => {
    const path = knowledgeLinkTargetPath(document, target);
    const item = path === null ? undefined : targets.get(path);
    if (item === undefined) return whole;
    const reference = `\`lervo:${item.kind}/${item.itemId}\``;
    const titled =
      item.title !== null && item.title !== text ? `${reference}, "${item.title}"` : reference;
    return text.trim() === "" ? titled : `${text} (${titled})`;
  });
}
