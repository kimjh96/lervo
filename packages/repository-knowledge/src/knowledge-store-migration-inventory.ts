// What each tracked Lervo root does when a repository moves its knowledge to the store (ADR-0687,
// migration.md "Inventory"). The table is closed: a tracked `.lervo/**` root it does not name makes
// the plan fail instead of guessing whether its files move.
import { sha256 } from "./integrity.js";
import { knowledgeSkillItemId, type KnowledgeItemKind } from "./knowledge-store-ledger.js";

export type KnowledgeStoreMigrationDecision =
  /** Every file under the root moves. */
  | { decision: "moves"; root: string; kind: KnowledgeItemKind }
  /** A file moves only where Lervo's own record says Lervo generated it; any other file stays. */
  | { decision: "moves_where_generated"; root: string; kind: KnowledgeItemKind }
  | { decision: "stays"; root: string }
  /** A tracked `.lervo/**` root the inventory does not name; planning fails on it. */
  | { decision: "unlisted"; root: string };

interface InventoryRow {
  root: string;
  decision: "moves" | "moves_where_generated" | "stays";
  kind?: KnowledgeItemKind;
}

/** A root ending in `/` is a directory; any other root is one file. */
const INVENTORY: readonly InventoryRow[] = [
  { root: "docs/instructions/generated/", decision: "moves", kind: "owner_rule" },
  { root: ".lervo/knowledge/concepts/", decision: "moves", kind: "catalog_entry" },
  {
    root: ".lervo/knowledge/document-normalizations/",
    decision: "moves",
    kind: "normalization_result",
  },
  { root: ".lervo/knowledge/source-lineage/", decision: "moves", kind: "citation" },
  { root: ".lervo/knowledge/claims/", decision: "moves", kind: "claim" },
  { root: ".lervo/knowledge/relations/", decision: "moves", kind: "relation" },
  {
    root: ".lervo/knowledge/history-acceptance.json",
    decision: "moves",
    kind: "lifecycle_baseline",
  },
  { root: "docs/knowledge/", decision: "moves_where_generated", kind: "catalog_entry" },
  { root: ".agents/skills/", decision: "moves_where_generated", kind: "learned_skill" },
  { root: ".claude/skills/", decision: "moves_where_generated", kind: "learned_skill" },
  { root: ".lervo/knowledge/policy.yaml", decision: "stays" },
  { root: ".lervo/knowledge/document-layout.yaml", decision: "stays" },
  { root: ".lervo/knowledge/instruction-bridges/", decision: "stays" },
  { root: ".lervo/generated/terminal-hooks/", decision: "stays" },
  { root: ".lervo/project.yaml", decision: "stays" },
  { root: ".lervo/.gitignore", decision: "stays" },
  { root: ".lervo/roles/", decision: "stays" },
  { root: ".lervo/verifications/", decision: "stays" },
  { root: ".lervo/environment-sources/", decision: "stays" },
  { root: ".lervo/environment-targets/", decision: "stays" },
  { root: ".lervo/search-retrieval-plan-bundles/", decision: "stays" },
  { root: ".lervo/deliberations/", decision: "stays" },
  { root: ".lervo/research/", decision: "stays" },
  { root: ".lervo/documents/", decision: "stays" },
  // Tracked in flemo, shiflo, or plen's working branch on 2026-12-04 (ADR-0708).
  { root: ".lervo/capabilities/", decision: "stays" },
  { root: ".lervo/capabilities.lock", decision: "stays" },
  { root: ".lervo/knowledge/convergence-asset-dispositions.json", decision: "stays" },
  { root: ".lervo/knowledge/convergence-delegation.json", decision: "stays" },
];

/** The roots whose every file moves; CI in store mode fails when a file appears under one. */
export const KNOWLEDGE_MOVED_ROOTS: readonly string[] = INVENTORY.filter(
  (row) => row.decision === "moves",
).map((row) => row.root);

function within(path: string, root: string): boolean {
  return root.endsWith("/") ? path.startsWith(root) : path === root;
}

/**
 * The root a tracked path that no row names is reported under: its first two segments below
 * `.lervo/`, such as `.lervo/knowledge/bundles/`, so one unknown folder is one finding.
 */
function unlistedRoot(path: string): string {
  const segments = path.split("/");
  return segments.length <= 3 ? path : `${segments.slice(0, 3).join("/")}/`;
}

/** The inventory decision of one tracked path, or `null` for a path outside every root. */
export function knowledgeStoreMigrationDecision(
  path: string,
): KnowledgeStoreMigrationDecision | null {
  const row = INVENTORY.find((candidate) => within(path, candidate.root));
  if (row !== undefined) {
    if (row.decision === "stays") return { decision: "stays", root: row.root };
    return { decision: row.decision, root: row.root, kind: row.kind! };
  }
  return path.startsWith(".lervo/") ? { decision: "unlisted", root: unlistedRoot(path) } : null;
}

const RULE_FILE = /^docs\/instructions\/generated\/(rule_[a-f0-9]{24})\.md$/u;
const SKILL_FILE = /^\.agents\/skills\/([a-z0-9][a-z0-9-]{0,63})\/SKILL\.md$/u;

const PATH_ITEM_PREFIX: Partial<Record<KnowledgeItemKind, string>> = {
  catalog_entry: "catalog",
  normalization_result: "normalization",
  citation: "citation",
  claim: "claim",
  relation: "relation",
  lifecycle_baseline: "baseline",
};

/**
 * The store item a moved file becomes. An owner rule keeps its rule ID and a learned skill its
 * name's item, so readers that already know them find the same item; every other file is named by
 * its former path's digest, which the alias table maps back. `null` when the file cannot be one
 * item, such as a rule file whose name is not a rule ID.
 */
export function knowledgeStoreMigrationItemId(
  kind: KnowledgeItemKind,
  path: string,
): string | null {
  if (kind === "owner_rule") return RULE_FILE.exec(path)?.[1] ?? null;
  if (kind === "learned_skill") {
    const name = SKILL_FILE.exec(path)?.[1];
    return name === undefined ? null : knowledgeSkillItemId(name);
  }
  const prefix = PATH_ITEM_PREFIX[kind];
  if (prefix === undefined) return null;
  return `${prefix}_${sha256(path).slice("sha256:".length, "sha256:".length + 24)}`;
}

/** The store item of a repository's moved lifecycle baseline, which baseline assessment reads. */
export const KNOWLEDGE_LIFECYCLE_BASELINE_PATH = ".lervo/knowledge/history-acceptance.json";
export const KNOWLEDGE_LIFECYCLE_BASELINE_ITEM_ID = knowledgeStoreMigrationItemId(
  "lifecycle_baseline",
  KNOWLEDGE_LIFECYCLE_BASELINE_PATH,
)!;
