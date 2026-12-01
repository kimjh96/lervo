// What a convergence view starts from (knowledge-store.md "Convergence under store authority"):
// the checkout's committed HEAD, with the store's knowledge written back at its former paths, every
// proposal still pending against those committed bytes applied, and the repository policy at
// `repository` authority. Convergence there reads exactly what a repository-authority checkout
// would hold, so every reader, lint, and suite works unchanged. Uncommitted edits in the checkout
// never enter the view: a proposal's base is always committed bytes.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  sha256,
  withPolicyKnowledgeAuthority,
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
} from "@lervo/repository-knowledge";

import {
  documentProposalPending,
  readDocumentProposalContent,
  readDocumentProposals,
} from "./knowledge-store-document-proposal.js";
import { readKnowledgeItemPaths } from "./knowledge-store-item-paths.js";
import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";
import { committedFiles, writeBaseCommit } from "./knowledge-store-view-git.js";

export const KNOWLEDGE_POLICY_PATH = ".lervo/knowledge/policy.yaml";

export interface KnowledgeStoreViewBase {
  head: string;
  /** Every path the base sets over `head`: bytes, or `null` for a removal. */
  entries: Map<string, Uint8Array | null>;
  /** Names the base's content, so an unchanged store and HEAD rebuild nothing. */
  digest: string;
}

async function ruleFiles(
  storage: KnowledgeStoreStorage,
  ledger: ReturnType<typeof readKnowledgeStore>,
): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  for (const item of ledger.items.values()) {
    if (item.kind !== "owner_rule") continue;
    const profile = await readKnowledgeRuleProfile(storage, ledger, item.itemId).catch(() => null);
    // A retired or superseded rule had no file under repository authority either.
    if (profile === null || profile.state === "retired" || profile.state === "superseded") continue;
    files.set(
      `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/${item.itemId}.md`,
      await readKnowledgeContent(storage, item.contentHash),
    );
  }
  return files;
}

/** The entries a view's base sets over the checkout's `head`. */
export async function knowledgeStoreViewBase(
  checkoutRoot: string,
  storage: KnowledgeStoreStorage,
  head: string,
): Promise<KnowledgeStoreViewBase> {
  const ledger = readKnowledgeStore(storage);
  const entries = new Map<string, Uint8Array | null>();
  for (const [itemId, path] of await readKnowledgeItemPaths(storage, ledger))
    entries.set(path, await readKnowledgeContent(storage, ledger.items.get(itemId)!.contentHash));
  for (const [path, bytes] of await ruleFiles(storage, ledger)) entries.set(path, bytes);
  const proposals = await readDocumentProposals(storage, ledger);
  const committed = await committedFiles(checkoutRoot, head, [
    ...new Set([...proposals.map((proposal) => proposal.path), KNOWLEDGE_POLICY_PATH]),
  ]);
  for (const proposal of proposals) {
    const bytes = committed.get(proposal.path);
    if (!documentProposalPending(proposal, bytes === undefined ? null : sha256(bytes))) continue;
    entries.set(proposal.path, await readDocumentProposalContent(storage, proposal));
  }
  const policy = committed.get(KNOWLEDGE_POLICY_PATH);
  if (policy !== undefined)
    entries.set(
      KNOWLEDGE_POLICY_PATH,
      new TextEncoder().encode(withPolicyKnowledgeAuthority(policy.toString("utf8"), "repository")),
    );
  const digest = sha256(
    canonicalJson({
      head,
      entries: [...entries]
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([path, bytes]) => [path, bytes === null ? null : sha256(bytes)]),
    }),
  );
  return { head, entries, digest };
}

/** Writes the base as a commit on `head`; the same base is the same commit. */
export function writeKnowledgeStoreViewBase(
  checkoutRoot: string,
  base: KnowledgeStoreViewBase,
): Promise<string> {
  return writeBaseCommit(checkoutRoot, base.head, base.entries);
}
