import type { RepositoryLayoutHeldRegistryItem } from "@lervo/repository-knowledge";

/** Upgrade, migration, and attention reports name at most this many held registry files. */
export const MAXIMUM_REGISTRY_HOLD_ITEMS = 16;

const HOLDS: Record<RepositoryLayoutHeldRegistryItem["holds"], string> = {
  concept: "its document's moves wait; its part of the registry digest is its reason",
  machine_move: "its move to the sharded path waits",
  ownership_upgrade: "its ownership upgrade waits",
};

/**
 * Owner rule rule_71ba2fb3: a registry file Lervo held instead of reading is named with its
 * reason and what waits on it, never passed silently. `total` is the full count when `items` was
 * already truncated for a bounded report.
 */
export function heldRegistryItemLines(
  items: readonly RepositoryLayoutHeldRegistryItem[],
  indent: string,
  total = items.length,
): string[] {
  if (total === 0) return [];
  return [
    `${indent}Registry files held: ${total}`,
    ...items
      .slice(0, MAXIMUM_REGISTRY_HOLD_ITEMS)
      .map((item) => `${indent}  ${item.path}: ${item.reason} (${HOLDS[item.holds]})`),
  ];
}

/** What clears one held file; everything else in the plan has already gone on without it. */
function heldRegistryItemInstruction(item: RepositoryLayoutHeldRegistryItem): string {
  const subject =
    item.holds === "concept" && item.documentPath !== undefined
      ? `${item.path} (the concept of ${item.documentPath})`
      : item.path;
  return `Lervo could not read ${subject} safely: it is ${item.reason}. Only what depends on that file waits; the rest of the knowledge refresh goes on. Lervo reads it again on every refresh and does not rewrite it while it is held; the structural refresh that runs once the layout is current rebuilds a generated concept. If it is a link or a special file, put the regular file there or remove it.`;
}

/** Non-gating lifecycle advisories, one per held registry file, for operating attention. */
export function heldRegistryItemAdvisories(
  items: readonly RepositoryLayoutHeldRegistryItem[],
): Array<{ code: string; command: string; detail: string }> {
  return items.slice(0, MAXIMUM_REGISTRY_HOLD_ITEMS).map((item) => ({
    code: "knowledge_registry_item_held",
    command: heldRegistryItemInstruction(item),
    detail: `${item.path}: ${item.reason}`,
  }));
}
