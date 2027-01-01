import { heldAgainstCanon, type AgentMemoryEntry } from "@lervo/repository-knowledge";

interface MemoryVersion {
  readonly itemId: string;
  readonly entry: AgentMemoryEntry;
}

const textOfItem = ({ itemId, entry }: MemoryVersion) => JSON.stringify([itemId, entry.text]);

/**
 * Which of the versions a recall `found` canon withholds, given the `current` entries of their
 * items. An owner rule wins over memory, so a withheld text reaches no session as memory.
 *
 * - Every version of an item whose current entry is held: the one before the hold has the same text.
 * - A version that carries a hold, and any other version of that item with the same text: an older
 *   held version outlives a newer text.
 * - Not a text the item's current entry gives unheld, as after a release or a consistent check:
 *   delivery gives it too, and withholding it would record a false omission.
 */
export function withheldAgentMemory(
  found: readonly MemoryVersion[],
  current: readonly MemoryVersion[],
): (version: MemoryVersion) => boolean {
  const held = (version: MemoryVersion) => heldAgainstCanon(version.entry);
  const heldItems = new Set(current.filter(held).map(({ itemId }) => itemId));
  const givenTexts = new Set(current.filter((version) => !held(version)).map(textOfItem));
  const heldTexts = new Set(found.filter(held).map(textOfItem));
  return (version) =>
    heldItems.has(version.itemId) ||
    ((held(version) || heldTexts.has(textOfItem(version))) && !givenTexts.has(textOfItem(version)));
}
