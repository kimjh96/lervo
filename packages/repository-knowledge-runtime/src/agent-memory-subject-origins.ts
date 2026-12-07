import { resolve } from "node:path";

import { recordEffectNotice } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemorySubjectWasFromPaths,
  canonicalJson,
  parseAgentMemoryEntry,
  serializeAgentMemoryEntry,
  sha256,
  type AgentMemoryEntry,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import { AGENT_MEMORY_STATE_ROOT } from "./agent-memory-git.js";
import { readKnowledgeContent, readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * Entries written before `subjectFrom` existed do not say who named their subject (#1381). The
 * knowledge resident judges each agent-level item without the field from its first version
 * (`agentMemorySubjectWasFromPaths`) and writes `subjectFrom: paths` on those Lervo named, as one
 * store version. Only the field changes, so every item's earlier content stays its previous
 * version, and the notice names the version and how many items it changed. Every writer of an
 * agent's record names `paths` or `agent` when it creates the item, so the judgment depends only on
 * the shared store: another checkout of the project, with its own state file, finds the same items
 * and marks nothing new. The state file only spares a checkout the read.
 */
const STATE_FILE = "subject-origins.json";

export type SubjectOriginBackfill =
  | { status: "done_before" }
  | { status: "moved" }
  | { status: "completed"; changed: number; version: number | null };

/** The content hash an item was created with, in its current life: after its last removal. */
export function agentMemoryFirstContentHash(
  ledger: KnowledgeStoreLedger,
  itemId: string,
): string | null {
  const history = ledger.history.get(itemId) ?? [];
  const removed = history.findLastIndex(({ contentHash }) => contentHash === null);
  return history[removed + 1]?.contentHash ?? null;
}

async function entryAt(
  storage: KnowledgeStoreStorage,
  contentHash: string | null,
): Promise<AgentMemoryEntry | null> {
  if (contentHash === null) return null;
  return readKnowledgeContent(storage, contentHash).then(parseAgentMemoryEntry, () => null);
}

/** The items to mark, each with its current content and the content that marks it. */
async function plan(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
): Promise<{ itemId: string; current: string; entry: AgentMemoryEntry }[]> {
  const marks: { itemId: string; current: string; entry: AgentMemoryEntry }[] = [];
  for (const item of ledger.items.values()) {
    if (item.kind !== "agent_memory") continue;
    const current = await entryAt(storage, item.contentHash);
    if (current === null || current.level !== "agent" || current.subjectFrom !== undefined)
      continue;
    const first = await entryAt(storage, agentMemoryFirstContentHash(ledger, item.itemId));
    if (first === null || !agentMemorySubjectWasFromPaths(first)) continue;
    marks.push({
      itemId: item.itemId,
      current: item.contentHash,
      entry: { ...current, subjectFrom: "paths" },
    });
  }
  return marks;
}

type Notice = Parameters<typeof recordEffectNotice>[1];

interface BackfillState {
  doneAt?: unknown;
  changed?: unknown;
  version?: unknown;
  /** A notice not written yet, tried again by each later cycle. */
  unsent?: Notice | null;
}

async function writeState(root: string, state: BackfillState): Promise<void> {
  await writePrivate(root, AGENT_MEMORY_STATE_ROOT, STATE_FILE, { schemaVersion: 1, ...state });
}

/** Tells the notice, keeping it as unsent when the journal refuses it. */
async function tell(notice: Notice | null, root: string): Promise<Notice | null> {
  if (notice === null) return null;
  return recordEffectNotice(root, notice).then(
    () => null,
    () => notice,
  );
}

/** Runs the backfill unless this checkout ran it; `moved` when a write landed meanwhile. */
export async function backfillSubjectOrigins(input: {
  store: KnowledgeStoreStorage;
  root: string;
  now: Date;
}): Promise<SubjectOriginBackfill> {
  const state = (await readPrivate(
    resolve(input.root, AGENT_MEMORY_STATE_ROOT, STATE_FILE),
  )) as BackfillState | null;
  if (typeof state?.doneAt === "string") {
    if ((state.unsent ?? null) !== null)
      await writeState(input.root, { ...state, unsent: await tell(state.unsent!, input.root) });
    return { status: "done_before" };
  }
  const ledger = readKnowledgeStore(input.store);
  const marks = await plan(input.store, ledger);
  const at = input.now.toISOString();
  let version: number | null = null;
  let notice: Notice | null = null;
  if (marks.length > 0) {
    const contents = new Map<string, Uint8Array>();
    const changes = marks.map(({ itemId, entry }) => {
      const bytes = serializeAgentMemoryEntry(entry);
      const contentHash = sha256(bytes);
      contents.set(contentHash, bytes);
      return { itemId, kind: "agent_memory" as const, contentHash };
    });
    const decision = await writeKnowledge(input.store, {
      request: {
        requestId: `kwr_${sha256(canonicalJson(["subject_origins", ledger.version, changes])).slice(7, 31)}`,
        origin: "lervo",
        // Each item is decided on the content read here: one written since refuses the whole
        // version, and the next cycle judges again.
        baseVersion: ledger.version,
        afterRequestIds: [],
        changes,
      },
      contents,
      writer: "local",
      now: input.now,
    });
    if (decision.outcome === "rejected") {
      if (decision.failureCode === "base_superseded") return { status: "moved" };
      throw new Error(`The subject origin backfill was refused: ${decision.detail}`);
    }
    version = decision.version;
    notice = {
      noticeId: `agent_memory_subject_origins:${version}`,
      occurredAt: at,
      effect: "agent_memory_subject_origins",
      targets: marks.map(({ itemId }) => itemId),
      reason: `${marks.length} lessons written before Lervo recorded who named a subject were marked as named from their paths, judged from each one's first version; store version ${version} changed only that field`,
      crossCheck: {
        reviewers: ["each item's first version in the store history"],
        verdict: "agreed",
      },
      undo: `none needed for any text: each item's content before store version ${version} is its previous version, and differs only by subjectFrom`,
    };
  }
  // The version is written, so the backfill is done; a notice the journal refused is kept unsent.
  await writeState(input.root, {
    doneAt: at,
    changed: marks.length,
    version,
    unsent: await tell(notice, input.root),
  });
  return { status: "completed", changed: marks.length, version };
}
