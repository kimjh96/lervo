// What convergence harvest could not carry to the store under store authority (knowledge-store.md
// "Convergence under store authority"), as attention issues: one per path and content, never
// repeated while the same bytes keep being skipped.
import { realpath } from "node:fs/promises";

import {
  knowledgeStoreViewLocation,
  readKnowledgeStoreViewSkips,
} from "@lervo/repository-knowledge-runtime";

import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";

type Issue = TerminalLifecycleInspection["issues"][number];

const COMMANDS: Record<string, string> = {
  knowledge_store_view_rule_effect:
    "nothing to do by hand: convergence changed an owner rule or learned skill file, which only its own writer changes; restate the rule to Lervo if the change is wanted",
  knowledge_store_view_stays_effect:
    "review the change in the repository: convergence changed a Lervo-managed file that stays in the repository, which no pull request would pick up as a proposal",
  knowledge_store_view_generated_effect:
    "review the change in the repository: convergence changed a file the ownership registry marks Lervo-generated outside every knowledge root, which no pull request would pick up as a proposal",
  knowledge_store_view_path_unknown:
    "report it to the Lervo maintainers: convergence wrote a .lervo path the migration inventory does not name, so harvest left it out",
  knowledge_store_view_item_too_large:
    "split the source document: the knowledge item convergence derived from it is over the store's 64 KiB bound",
  knowledge_store_view_path_unsupported:
    "nothing to do by hand: convergence left a link or special file, which the store does not hold",
  knowledge_store_view_group_skipped:
    "see the other skipped path of the same effect; this path waits with it so the effect stays whole",
};

/** One issue per skipped path and content in the checkout's convergence view, or none. */
export async function readKnowledgeStoreViewAttention(root: string): Promise<Issue[]> {
  const real = await realpath(root).catch(() => null);
  if (real === null) return [];
  const skips = await readKnowledgeStoreViewSkips(knowledgeStoreViewLocation(real));
  return (skips?.skipped ?? []).map((skip) => ({
    code: skip.reason,
    command: COMMANDS[skip.reason] ?? "run lervo doctor",
    detail: `${skip.path} (since ${skip.firstSeenAt})`,
  }));
}
