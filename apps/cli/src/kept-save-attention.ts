import type { KnowledgeSaveKeptAttentionItemV1 } from "@lervo/application-contract";
import type { listKeptSaves } from "@lervo/repository-knowledge";

export type KeptSaves = Awaited<ReturnType<typeof listKeptSaves>>;

/**
 * One owner item per save Lervo kept beside a newer one. It reads the kept files themselves, so a
 * save is named for as long as it is there, whichever write or recovery kept it.
 */
export function keptSaveAttentionItems(
  saves: KeptSaves | null | undefined,
): KnowledgeSaveKeptAttentionItemV1[] {
  return (saves ?? []).map(({ path, keptAt, since }) => ({
    schemaVersion: 1,
    kind: "knowledge_save_kept",
    itemId: `knowledge_save_kept:${keptAt}`,
    state: "action_required",
    path: keptAt,
    savedPath: path,
    since,
    actionOwner: "user",
    requiresUserAction: true,
    blocking: false,
    instruction:
      `${path} was saved twice while Lervo was writing it. The newer save is in place and the ` +
      `older one is at ${keptAt}. Compare them, keep what you need, then delete ${keptAt}.`,
  }));
}
