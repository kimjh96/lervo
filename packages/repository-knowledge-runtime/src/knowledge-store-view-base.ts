// What a convergence view starts from (knowledge-store.md "Convergence under store authority"):
// the commit `knowledgeStoreViewHead` names, with the store's knowledge written back at its former paths, every
// proposal still pending against those committed bytes applied, and the repository policy at
// `repository` authority. Convergence there reads exactly what a repository-authority checkout
// would hold, so every reader, lint, and suite works unchanged. Uncommitted edits in the checkout
// never enter the view, except the Lervo setup of a repository where nobody committed one
// (ADR-0987): a proposal's base is always committed bytes.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  INSTRUCTION_BRIDGE_DIRECTORY,
  instructionBridgeEntrypoints,
  isInstructionBridgeRecordPath,
  rebindInstructionBridgeRecord,
  sha256,
  withPolicyKnowledgeAuthority,
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  KNOWLEDGE_MOVED_ROOTS,
} from "@lervo/repository-knowledge";

import {
  documentProposalPending,
  readDocumentProposalContent,
  readDocumentProposals,
} from "./knowledge-store-document-proposal.js";
import { readKnowledgeItemPaths } from "./knowledge-store-item-paths.js";
import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";
import { committedFiles, committedPaths, writeBaseCommit } from "./knowledge-store-view-git.js";

export const KNOWLEDGE_POLICY_PATH = ".lervo/knowledge/policy.yaml";

export interface KnowledgeStoreViewBase {
  head: string;
  /** Every path the base sets over `head`: bytes, or `null` for a removal. */
  entries: Map<string, Uint8Array | null>;
  /** The proposal items applied, with the content hash read, by item ID. */
  proposals: Map<string, string>;
  /** Bridge records the base rebound: no change of the view shows them, so harvest is told. */
  reboundRecords: string[];
  /** Names the base's content, so an unchanged store and `head` rebuild nothing. */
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

/**
 * Binds each instruction bridge record to the entrypoint bytes the base holds (ADR-0912). A pending
 * proposal can set an entrypoint without its record, such as after a commit moved the record's
 * base; the view would then start stale, and every effect verified in it would be refused. Returns
 * the records it changed.
 */
async function rebindInstructionBridges(
  checkoutRoot: string,
  head: string,
  entries: Map<string, Uint8Array | null>,
): Promise<string[]> {
  const rebindings: string[] = [];
  const held = async (paths: readonly string[]) => {
    const committed = await committedFiles(
      checkoutRoot,
      head,
      paths.filter((path) => !entries.has(path)),
    );
    return new Map(paths.map((path) => [path, entries.get(path) ?? committed.get(path) ?? null]));
  };
  const records = new Set([
    ...(await committedPaths(checkoutRoot, head, [`${INSTRUCTION_BRIDGE_DIRECTORY}/`])),
    ...[...entries.keys()].filter(isInstructionBridgeRecordPath),
  ]);
  for (const [path, record] of await held([...records])) {
    if (record === null) continue;
    const entrypoints = instructionBridgeEntrypoints(record);
    // Bytes the base leaves as committed are the repository's own, stale or not.
    if (![path, ...entrypoints].some((name) => entries.has(name))) continue;
    const bytes = await held(entrypoints);
    const rebound = rebindInstructionBridgeRecord(record, (name) => {
      const content = bytes.get(name) ?? null;
      return content === null ? null : sha256(content);
    });
    if (rebound === null) continue;
    entries.set(path, new TextEncoder().encode(rebound));
    rebindings.push(path);
  }
  return rebindings;
}

/**
 * The entries a view's base sets over `head`, a commit of the checkout's repository. `setup` is the
 * Lervo setup that `head` lacks, by path: empty when `head` holds it. What the store holds or a
 * pending proposal sets goes over it.
 */
export async function knowledgeStoreViewBase(
  checkoutRoot: string,
  storage: KnowledgeStoreStorage,
  head: string,
  setup: ReadonlyMap<string, Uint8Array>,
): Promise<KnowledgeStoreViewBase> {
  const ledger = readKnowledgeStore(storage);
  const entries = new Map<string, Uint8Array | null>(setup);
  for (const [itemId, path] of await readKnowledgeItemPaths(storage, ledger))
    entries.set(path, await readKnowledgeContent(storage, ledger.items.get(itemId)!.contentHash));
  for (const [path, bytes] of await ruleFiles(storage, ledger)) entries.set(path, bytes);
  const proposals = await readDocumentProposals(storage, ledger);
  const committed = await committedFiles(checkoutRoot, head, [
    ...new Set([...proposals.map((proposal) => proposal.path), KNOWLEDGE_POLICY_PATH]),
  ]);
  const applied = new Map<string, string>();
  for (const proposal of proposals) {
    const bytes = committed.get(proposal.path);
    if (!documentProposalPending(proposal, bytes === undefined ? null : sha256(bytes))) continue;
    entries.set(proposal.path, await readDocumentProposalContent(storage, proposal));
    applied.set(proposal.itemId, proposal.itemContentHash);
  }
  const reboundRecords = await rebindInstructionBridges(checkoutRoot, head, entries);
  // A file under a moved root that the store does not hold, such as one left before the cleanup
  // merges or one whose item was removed since, is not in the base, as under repository authority.
  for (const path of await committedPaths(checkoutRoot, head, [
    ...KNOWLEDGE_MOVED_ROOTS,
    `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/`,
  ]))
    if (!entries.has(path)) entries.set(path, null);
  const policy = committed.get(KNOWLEDGE_POLICY_PATH) ?? setup.get(KNOWLEDGE_POLICY_PATH);
  if (policy !== undefined)
    entries.set(
      KNOWLEDGE_POLICY_PATH,
      new TextEncoder().encode(
        withPolicyKnowledgeAuthority(new TextDecoder().decode(policy), "repository"),
      ),
    );
  // The applied proposal items name the base too: another writer can rewrite one with the same
  // content, and harvest compares against the item hashes the base recorded, so they must be read
  // again whenever one changes.
  const digest = sha256(
    canonicalJson({
      head,
      entries: [...entries]
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([path, bytes]) => [path, bytes === null ? null : sha256(bytes)]),
      proposals: [...applied].sort(([left], [right]) => (left < right ? -1 : 1)),
    }),
  );
  return { head, entries, proposals: applied, reboundRecords, digest };
}

/** Writes the base as a commit on `head`; the same base is the same commit. */
export function writeKnowledgeStoreViewBase(
  checkoutRoot: string,
  base: KnowledgeStoreViewBase,
): Promise<string> {
  return writeBaseCommit(checkoutRoot, base.head, base.entries);
}
