// Where each path convergence changed in its view goes (knowledge-store.md "Convergence under
// store authority"). Pure: the inventory and the ownership registry decide, never the content.
import {
  instructionBridgeEntrypoints,
  isInstructionBridgeRecordPath,
  knowledgeStoreMigrationDecision,
  knowledgeStoreMigrationItemId,
  normalizationRecordPaths,
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  type KnowledgeItemKind,
} from "@lervo/repository-knowledge";

export type KnowledgeStoreViewSkipReason =
  /** An owner rule or learned skill: only its own writer changes it, never harvest. */
  | "knowledge_store_view_rule_effect"
  /**
   * A Lervo-managed file that stays in the repository and is no layout or bridge record, such as
   * a role or the terminal hook launcher: a person reviews it in the repository.
   */
  | "knowledge_store_view_stays_effect"
  /** A `.lervo/` path the inventory does not name. */
  | "knowledge_store_view_path_unknown"
  /** An item over the store's 64 KiB bound. */
  | "knowledge_store_view_item_too_large"
  /** Not a regular file, such as a link. */
  | "knowledge_store_view_path_unsupported"
  /** Another path of the same atomic effect was skipped. */
  | "knowledge_store_view_group_skipped";

export type KnowledgeStoreViewDisposition =
  | { to: "item"; kind: KnowledgeItemKind; itemId: string }
  | { to: "proposal" }
  | { to: "skip"; reason: KnowledgeStoreViewSkipReason };

/** The staying files Lervo's own layout moves and bridge updates write (pli_125217f2). */
const PROPOSED_STAYING = [
  ".lervo/knowledge/document-layout.yaml",
  ".lervo/knowledge/instruction-bridges/",
];

const RULE_AND_SKILL_ROOTS = [
  `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/`,
  ".agents/skills/",
  ".claude/skills/",
];

/**
 * The disposition of one changed path, total over every path: a store item, a proposal, or a skip
 * that attention reports; nothing is dropped without one of these. `ownership` is the registry's
 * mode for the path, or `null` when the registry does not name it. A file under a moved root is
 * its item, except a person's document there; every other file outside the rule and skill roots
 * is a proposal, the Lervo-managed and generated ones included.
 */
export function knowledgeStoreViewDisposition(
  path: string,
  ownership: string | null,
): KnowledgeStoreViewDisposition {
  if (RULE_AND_SKILL_ROOTS.some((root) => path.startsWith(root)))
    return { to: "skip", reason: "knowledge_store_view_rule_effect" };
  const decision = knowledgeStoreMigrationDecision(path);
  const item = (kind: KnowledgeItemKind): KnowledgeStoreViewDisposition => {
    const itemId = knowledgeStoreMigrationItemId(kind, path);
    return itemId === null
      ? { to: "skip", reason: "knowledge_store_view_path_unknown" }
      : { to: "item", kind, itemId };
  };
  if (decision?.decision === "moves") return item(decision.kind);
  if (decision?.decision === "moves_where_generated")
    return ownership === "lervo_generated" ? item(decision.kind) : { to: "proposal" };
  if (decision?.decision === "unlisted")
    return { to: "skip", reason: "knowledge_store_view_path_unknown" };
  if (decision?.decision === "stays" && !PROPOSED_STAYING.some((root) => path.startsWith(root)))
    return { to: "skip", reason: "knowledge_store_view_stays_effect" };
  // The layout record, a bridge record, and a generated file outside every root: Lervo's own layout
  // moves, bootstraps, and bridge updates write these, and under store authority each lands only
  // once its proposal is applied (pli_125217f2).
  return { to: "proposal" };
}

const NORMALIZATIONS = ".lervo/knowledge/document-normalizations/";

/**
 * The paths that form one atomic effect with a changed normalization record: the record, its
 * source, and its outputs. A changed instruction bridge record joins the effects that changed the
 * entrypoints it binds, since either alone leaves the binding stale (ADR-0912). Every other changed
 * path is an effect of its own.
 */
export function knowledgeStoreViewGroups(
  changed: ReadonlyMap<string, Uint8Array | null>,
): string[][] {
  const grouped = new Set<string>();
  const groups: string[][] = [];
  for (const [path, bytes] of changed) {
    if (!path.startsWith(NORMALIZATIONS) || bytes === null) continue;
    const members = [
      path,
      ...normalizationRecordPaths(new TextDecoder().decode(bytes)).filter((member) =>
        changed.has(member),
      ),
    ].filter((member) => !grouped.has(member));
    for (const member of members) grouped.add(member);
    groups.push([...new Set(members)]);
  }
  for (const path of changed.keys()) if (!grouped.has(path)) groups.push([path]);
  return joinInstructionBridges(groups, changed);
}

function joinInstructionBridges(
  groups: string[][],
  changed: ReadonlyMap<string, Uint8Array | null>,
): string[][] {
  let joined = groups;
  for (const [path, bytes] of changed) {
    if (!isInstructionBridgeRecordPath(path) || bytes === null) continue;
    const entrypoints = instructionBridgeEntrypoints(bytes);
    const bound = (group: readonly string[]) =>
      group.includes(path) || group.some((member) => entrypoints.includes(member));
    const members = joined.filter(bound);
    if (members.length < 2) continue;
    joined = [members.flat(), ...joined.filter((group) => !bound(group))];
  }
  return joined;
}

/** Whether a group came from normalization: it holds a normalization record. */
export function normalizationGroup(group: readonly string[]): boolean {
  return group.some((path) => path.startsWith(NORMALIZATIONS));
}
