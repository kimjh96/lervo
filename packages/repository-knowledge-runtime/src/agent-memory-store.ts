import { workRecordEventSchemaVersion } from "@lervo/event-contract";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryEntryProblem,
  agentMemoryEntryItemId,
  canonicalJson,
  carryUnmerged,
  parseAgentMemoryEntry,
  keepBesideCurrent,
  serializeAgentMemoryEntry,
  sha256,
  type AgentMemoryEntry,
  type AgentMemoryEvidence,
  type AgentMemoryKind,
  type AgentMemoryUnmergedText,
  type KnowledgeStoreLedger,
  provesResult,
} from "@lervo/repository-knowledge";

import { readKnowledgeContent, readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";
import { storeMemo } from "./knowledge-store-memo.js";

/**
 * An agent's memory in the knowledge store (ADR-0693): one `agent_memory` item per agent and
 * subject, written as a store version at schema 21. Lervo never takes an agent's word for a
 * result: each piece of evidence is checked first, and an entry whose check could not finish is
 * refused with its reason, never written unchecked.
 */
export type AgentMemoryEvidenceVerdict =
  { verdict: "verified" } | { verdict: "missing" } | { verdict: "unverified"; reason: string };

/** Checks one piece of evidence against live state, for an entry of `kind`. */
export type AgentMemoryEvidenceCheck = (
  evidence: AgentMemoryEvidence,
  kind: AgentMemoryKind,
) => Promise<AgentMemoryEvidenceVerdict>;

export type AgentMemoryErrorCode =
  | "agent_memory_invalid"
  | "agent_memory_wait_retired"
  /** Work records say who does what now (ADR-0700); an old commitment moves, and none is added. */
  | "agent_memory_commitment_retired"
  /** Named evidence that does not exist. */
  | "agent_memory_evidence_missing"
  /** Evidence a check could not finish; the entry waits for a check that can. */
  | "agent_memory_evidence_unverified"
  /** A decision or feedback would silently replace an open commitment on the same subject. */
  | "agent_memory_commitment_open"
  /** The item changed after the writer read it; the writer reads it again. */
  | "agent_memory_superseded";

export class AgentMemoryError extends Error {
  constructor(
    readonly code: AgentMemoryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AgentMemoryError";
  }
}

export interface AgentMemoryRecordResult {
  outcome: "recorded" | "unchanged";
  itemId: string;
  /** The store version that holds the entry. */
  version: number;
  /** The item's content now, which a session that is shown it can name as its next base. */
  contentHash: string;
  /** The texts kept beside the entry's own because its base had moved; empty when none. */
  unmerged: AgentMemoryUnmergedText[];
}

function describe(evidence: AgentMemoryEvidence): string {
  switch (evidence.kind) {
    case "commit":
      return `commit ${evidence.sha}`;
    case "pull_request":
      return `pull request ${evidence.repository}#${evidence.number}`;
    case "plan_item":
      return `plan item ${evidence.itemId}`;
    case "tag":
      return `tag ${evidence.name}`;
    case "file":
      return `file ${evidence.path}`;
  }
}

/**
 * Checks the entry's evidence. A pull request is text, never checked (ADR-0700), and shows no
 * result; an entry that already stood on one is kept through a rewrite with the same evidence.
 */
async function checkEvidence(
  entry: AgentMemoryEntry,
  stored: AgentMemoryEntry | null,
  check: AgentMemoryEvidenceCheck,
) {
  const checkable = entry.source.evidence.filter(({ kind }) => kind !== "pull_request");
  const kept =
    stored !== null &&
    canonicalJson(stored.source.evidence) === canonicalJson(entry.source.evidence);
  if (entry.kind === "result" && !kept && !checkable.some(provesResult))
    throw new AgentMemoryError(
      "agent_memory_evidence_missing",
      "A pull request does not show a result; name a commit, a tag, or a done plan item.",
    );
  const verdicts = await Promise.all(
    checkable.map(async (evidence) => ({
      evidence,
      ...(await check(evidence, entry.kind)),
    })),
  );
  const missing = verdicts.find((verdict) => verdict.verdict === "missing");
  if (missing !== undefined)
    throw new AgentMemoryError(
      "agent_memory_evidence_missing",
      `The ${describe(missing.evidence)} does not exist, or does not show this ${entry.kind}.`,
    );
  const unverified = verdicts.find((verdict) => verdict.verdict === "unverified");
  if (unverified !== undefined && unverified.verdict === "unverified")
    throw new AgentMemoryError(
      "agent_memory_evidence_unverified",
      `The ${describe(unverified.evidence)} could not be checked (${unverified.reason}); nothing was recorded.`,
    );
}

/**
 * The entry without its record time, which a repeat of the same entry does not change. An agent's
 * repeat also leaves a hold against canon in place: only the check sets or releases it.
 */
function sameEntry(stored: AgentMemoryEntry, entry: AgentMemoryEntry, keepsHold: boolean): boolean {
  const { recordedAt: _left, ...left } = stored;
  const { recordedAt: _right, ...right } = entry;
  if (keepsHold && (right.heldAgainstCanon ?? null) === null) {
    delete left.heldAgainstCanon;
    delete right.heldAgainstCanon;
  }
  return canonicalJson(left) === canonicalJson(right);
}

/** From here every process refuses to write a commitment (ADR-0700, "Moving old records"). */
function workRecordsWritten(storage: KnowledgeStoreStorage): boolean {
  return (storage.writableEventSchemaVersion ?? 1) >= workRecordEventSchemaVersion;
}

/** What Lervo read out of a turn never ends a commitment: that is the agent's own word. */
function readFromTurn(entry: AgentMemoryEntry): boolean {
  return entry.source.origin === "turn_capture" || entry.source.origin === "observed";
}

/** How many times a write is decided again after its base moved before it gives up, visibly. */
const RECORD_ATTEMPTS = 8;

export interface AgentMemoryRecordInput {
  entry: AgentMemoryEntry;
  checkEvidence: AgentMemoryEvidenceCheck;
  /**
   * The content hash the writer built `entry` from, or null when it read that the item does not
   * exist. Without it, the base is the item as this call reads it.
   */
  expectedContentHash?: string | null;
  /**
   * What happens when the item moved past the base. `refuse`, for a writer that rewrites a state it
   * read, such as the check against canon: `agent_memory_superseded`, and it reads again; a writer
   * that named no base decides again on the current item. `keep_both`, for an agent's own text:
   * one version keeps its text and the current ones, marked unmerged (ADR-0726 decision 5).
   */
  ifBaseMoved?: "refuse" | "keep_both";
  /**
   * What the write replaces in its base. `every_text`, the default: the version, every text kept
   * beside it included, as the merge the unmerged lines ask for with `lervo agent memory record`.
   * `own_text`, for a lesson written at the end of other work (`lervo work done --learned`): only
   * its text, so the texts its base kept beside stay unmerged until a merge.
   */
  replaces?: "every_text" | "own_text";
}

const superseded = (subject: string) =>
  new AgentMemoryError(
    "agent_memory_superseded",
    `"${subject}" changed after it was read; read it again.`,
  );

async function storedEntry(
  storage: KnowledgeStoreStorage,
  contentHash: string | undefined,
): Promise<AgentMemoryEntry | null> {
  if (contentHash === undefined) return null;
  // A base can name content this store never held, such as a subject line a hook delivered.
  return readKnowledgeContent(storage, contentHash).then(parseAgentMemoryEntry, () => null);
}

/**
 * An open commitment ends only by its result, a newer commitment, or its own close; a decision or a
 * correction on its subject would otherwise end it with nothing fulfilled.
 */
function refuseOverOpenCommitment(stored: AgentMemoryEntry | null, entry: AgentMemoryEntry): void {
  if (
    stored !== null &&
    stored.kind === "commitment" &&
    (stored.dormant ?? null) === null &&
    (entry.kind === "decision" || entry.kind === "feedback" || readFromTurn(entry))
  )
    throw new AgentMemoryError(
      "agent_memory_commitment_open",
      `"${entry.subject}" holds an open commitment; record its result or a new commitment, or use another subject.`,
    );
}

/**
 * Who named the subject is decided when the item is created, and every later version keeps it: a
 * later writer's `paths` or `agent` is dropped, so no writer turns a topic the agent named into one
 * paths can join (#1381). An item created without the field keeps none, even when a writer that
 * records it writes it again: only the backfill, judging its first version, sets it on an existing
 * item (`agent-memory-subject-origins`).
 */
function withSubjectOrigin(
  entry: AgentMemoryEntry,
  stored: AgentMemoryEntry | null,
): AgentMemoryEntry {
  if (stored === null) return entry;
  const { subjectFrom: _written, ...rest } = entry;
  return stored.subjectFrom === undefined ? rest : { ...rest, subjectFrom: stored.subjectFrom };
}

/**
 * Records `entry` as the current version of its agent's item on its subject. The same agent and
 * subject is one item, so a later entry merges into it, and the earlier one stays in history. A
 * repeat of the current entry changes nothing. The writer decides the write on its base: a write
 * never replaces a version its author did not read.
 */
export async function recordAgentMemory(
  storage: KnowledgeStoreStorage,
  input: AgentMemoryRecordInput,
): Promise<AgentMemoryRecordResult> {
  const problem = agentMemoryEntryProblem(input.entry);
  if (problem !== null) throw new AgentMemoryError("agent_memory_invalid", problem);
  if (input.entry.kind === "commitment" && workRecordsWritten(storage))
    throw new AgentMemoryError(
      "agent_memory_commitment_retired",
      "A commitment is a work record now; nothing was recorded.",
    );
  const itemId = agentMemoryEntryItemId(input.entry);
  const before = readKnowledgeStore(storage).items.get(itemId);
  await checkEvidence(
    input.entry,
    await storedEntry(storage, before?.contentHash),
    input.checkEvidence,
  );
  // The base is what the author read, through every attempt: each one rebuilds the write on the
  // item as it is then, so a text written meanwhile is kept beside it, never replaced.
  const base =
    input.expectedContentHash === undefined
      ? (before?.contentHash ?? null)
      : input.expectedContentHash;
  for (let attempt = 0; attempt < RECORD_ATTEMPTS; attempt += 1) {
    const written = await writeOnBase(storage, input, itemId, base);
    if (written !== "moved") return written;
  }
  throw new AgentMemoryError(
    "agent_memory_superseded",
    `"${input.entry.subject}" kept changing while it was recorded; nothing was recorded, record it again.`,
  );
}

/**
 * One attempt on the item as it is now: the entry, or, once the item moved past `base`, every text
 * kept beside the current one. `moved` when another write landed before the writer decided this.
 */
async function writeOnBase(
  storage: KnowledgeStoreStorage,
  input: AgentMemoryRecordInput,
  itemId: string,
  base: string | null,
): Promise<AgentMemoryRecordResult | "moved"> {
  const ledger = readKnowledgeStore(storage);
  const currentHash = ledger.items.get(itemId)?.contentHash ?? null;
  const stored = await storedEntry(storage, currentHash ?? undefined);
  const baseEntry = currentHash === base ? stored : await storedEntry(storage, base ?? undefined);
  let entry = input.replaces === "own_text" ? carryUnmerged(input.entry, baseEntry) : input.entry;
  if (currentHash !== base) {
    if ((input.ifBaseMoved ?? "refuse") === "keep_both")
      entry = stored === null ? entry : keepBesideCurrent(stored, entry, baseEntry);
    else if (input.expectedContentHash !== undefined) throw superseded(entry.subject);
  }
  entry = withSubjectOrigin(entry, stored);
  if (stored !== null && sameEntry(stored, entry, input.expectedContentHash === undefined))
    return {
      outcome: "unchanged",
      itemId,
      version: ledger.version,
      contentHash: currentHash!,
      unmerged: stored.unmerged ?? [],
    };
  refuseOverOpenCommitment(stored, entry);
  const problem = agentMemoryEntryProblem(entry);
  if (problem !== null) throw new AgentMemoryError("agent_memory_invalid", problem);
  const bytes = serializeAgentMemoryEntry(entry);
  const contentHash = sha256(bytes);
  const decision = await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(canonicalJson([itemId, contentHash, ledger.version])).slice(7, 31)}`,
      origin: "lervo",
      // The item at this version is `currentHash`, which `entry` was built on; the writer refuses
      // the write if another landed since.
      baseVersion: ledger.version,
      afterRequestIds: [],
      changes: [{ itemId, kind: "agent_memory", contentHash }],
    },
    contents: new Map([[contentHash, bytes]]),
    writer: "local",
    now: new Date(entry.recordedAt),
  });
  switch (decision.outcome) {
    case "publish":
    case "already_applied":
    case "unchanged":
      return {
        outcome: decision.outcome === "unchanged" ? "unchanged" : "recorded",
        itemId,
        version: decision.version,
        contentHash,
        unmerged: entry.unmerged ?? [],
      };
    case "rejected":
      if (decision.failureCode === "base_superseded") return "moved";
      throw new AgentMemoryError("agent_memory_invalid", decision.detail);
  }
}

export interface StoredAgentMemory {
  itemId: string;
  contentHash: string;
  entry: AgentMemoryEntry;
  /** The store version in which this entry became current. */
  version: number;
}

/**
 * Each store's parsed entries by content hash, kept across the store's opens (pli_95283bb6).
 * Content never changes under its hash, so a long-lived reader, such as the context server that
 * opens the store for every hook it serves or the anchor cycle that reads it several times a pass,
 * reads and verifies each entry once, not on every read; every entry used to be read from disk each
 * time (pli_1592bd40). A read keeps only the hashes the store names now, so the memo never holds
 * more than the store. Readers share the entries, so they are frozen.
 *
 * `all` is the whole read, newest first, for as long as the store's ledger is the one it was read
 * from: a tool hook that writes nothing then lists no history again. A read that could not read an
 * entry keeps none, so the next one tries that entry again.
 */
const parsed = storeMemo<{
  byHash: ReadonlyMap<string, AgentMemoryEntry>;
  all: { ledger: KnowledgeStoreLedger; entries: readonly StoredAgentMemory[] } | null;
}>();

function frozen<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const field of Object.values(value)) frozen(field);
  return value;
}

/**
 * An agent's current entries, or every agent's for `null`, newest first. An entry whose content
 * cannot be read or parsed is named in `unreadable`, never guessed at.
 */
export async function readAgentMemory(
  storage: KnowledgeStoreStorage,
  agentId: string | null,
): Promise<{ entries: StoredAgentMemory[]; unreadable: string[] }> {
  const of = (all: readonly StoredAgentMemory[]) =>
    all.filter((stored) => agentId === null || stored.entry.agentId === agentId);
  const ledger = readKnowledgeStore(storage);
  const remembered = parsed.get(storage);
  if (remembered?.all?.ledger === ledger)
    return { entries: of(remembered.all.entries), unreadable: [] };
  const known = remembered?.byHash;
  const kept = new Map<string, AgentMemoryEntry>();
  const entries: StoredAgentMemory[] = [];
  const unreadable: string[] = [];
  for (const item of ledger.items.values()) {
    if (item.kind !== "agent_memory") continue;
    const entry =
      known?.get(item.contentHash) ??
      kept.get(item.contentHash) ??
      (await readKnowledgeContent(storage, item.contentHash).then(
        (bytes) => frozen(parseAgentMemoryEntry(bytes)),
        () => null,
      ));
    if (entry === null) {
      unreadable.push(item.itemId);
      continue;
    }
    kept.set(item.contentHash, entry);
    const version = ledger.history.get(item.itemId)?.at(-1)?.version ?? ledger.version;
    entries.push(
      Object.freeze({ itemId: item.itemId, contentHash: item.contentHash, entry, version }),
    );
  }
  entries.sort((left, right) => right.version - left.version);
  parsed.set(storage, {
    byHash: kept,
    all: unreadable.length === 0 ? { ledger, entries } : null,
  });
  return { entries: of(entries), unreadable };
}
