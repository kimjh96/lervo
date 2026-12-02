import { workRecordEventSchemaVersion } from "@lervo/event-contract";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_WITHDRAWN_TEXT,
  agentMemoryEntryProblem,
  agentMemoryEntryItemId,
  agentMemoryItemId,
  canonicalJson,
  parseAgentMemoryEntry,
  serializeAgentMemoryEntry,
  sha256,
  type AgentMemoryEntry,
  type AgentMemoryEvidence,
  type AgentMemoryKind,
  provesResult,
} from "@lervo/repository-knowledge";

import { readKnowledgeContent, readKnowledgeStore, writeKnowledge } from "./knowledge-store.js";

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
  /** A hand-off whose receiver does not hold the same commitment, recorded at the hand-off. */
  | "agent_memory_handoff_unmatched"
  /** The item changed after the writer read it; the writer reads it again. */
  | "agent_memory_superseded"
  /** A withdrawal of a commitment the agent recorded itself, or not in the withdrawal's form. */
  | "agent_memory_withdrawal_refused";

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

/** A `decision` that ends the giver's open commitment by handing it to another agent (ADR-0696). */
export interface AgentMemoryHandoff {
  /** The receiving agent, which must already hold the same commitment on the subject. */
  receiverId: string;
}

/**
 * Whether the receiver holds `given` as its own commitment: same subject, text, `closesOn`, and
 * `waitsOn` (`since` included), recorded at the hand-off's own `recordedAt`. The receiver's write
 * goes first, so a giver's commitment never ends with no one holding it.
 */
async function receiverHolds(
  storage: KnowledgeStoreStorage,
  given: AgentMemoryEntry,
  decision: AgentMemoryEntry,
  receiverId: string,
): Promise<boolean> {
  if (receiverId === decision.agentId) return false;
  const held = readKnowledgeStore(storage).items.get(agentMemoryItemId(receiverId, given.subject));
  if (held === undefined) return false;
  const received = parseAgentMemoryEntry(await readKnowledgeContent(storage, held.contentHash));
  return (
    received !== null &&
    received.kind === "commitment" &&
    (received.dormant ?? null) === null &&
    received.text === given.text &&
    canonicalJson(received.closesOn) === canonicalJson(given.closesOn) &&
    canonicalJson(received.waitsOn ?? null) === canonicalJson(given.waitsOn ?? null) &&
    received.recordedAt === decision.recordedAt
  );
}

/**
 * A withdrawal ends only a commitment Lervo captured from a turn, which the agent never took on
 * itself, with a `decision` whose text is exactly {@link AGENT_MEMORY_WITHDRAWN_TEXT}. A commitment
 * the agent recorded is its own word: it ends by its result, a wait, or a hand-off.
 */
function checkWithdrawal(stored: AgentMemoryEntry | null, entry: AgentMemoryEntry): void {
  if (stored?.kind !== "commitment")
    throw new AgentMemoryError(
      "agent_memory_withdrawal_refused",
      `"${entry.subject}" holds no open commitment to withdraw.`,
    );
  if (stored.source.origin !== "turn_capture")
    throw new AgentMemoryError(
      "agent_memory_withdrawal_refused",
      `"${entry.subject}" is a commitment the agent recorded itself; finish it, wait on its event, or hand it over.`,
    );
  if (entry.kind !== "decision" || entry.text !== AGENT_MEMORY_WITHDRAWN_TEXT)
    throw new AgentMemoryError(
      "agent_memory_withdrawal_refused",
      `A withdrawal is a decision whose text is "${AGENT_MEMORY_WITHDRAWN_TEXT}".`,
    );
}

/**
 * Records `entry` as the current version of its agent's item on its subject. The same agent and
 * subject is one item, so a later entry merges into it, and the earlier one stays in history. A
 * repeat of the current entry changes nothing. `handoff` lets a `decision` end the agent's open
 * commitment only once the receiver holds that same commitment. `withdrawal` lets a `decision`
 * end a commitment Lervo captured from a turn (`turn_capture`) that held none (ADR-0696).
 */
export async function recordAgentMemory(
  storage: KnowledgeStoreStorage,
  input: {
    entry: AgentMemoryEntry;
    checkEvidence: AgentMemoryEvidenceCheck;
    handoff?: AgentMemoryHandoff;
    /**
     * For a writer that built `entry` from an earlier read, such as the check against canon: the
     * content hash it read. The write is refused with `agent_memory_superseded` once the item moved.
     */
    expectedContentHash?: string;
    withdrawal?: true;
  },
): Promise<AgentMemoryRecordResult> {
  const { entry } = input;
  const problem = agentMemoryEntryProblem(entry);
  if (problem !== null) throw new AgentMemoryError("agent_memory_invalid", problem);
  if (entry.kind === "commitment" && workRecordsWritten(storage))
    throw new AgentMemoryError(
      "agent_memory_commitment_retired",
      "A commitment is a work record now; nothing was recorded.",
    );
  const itemId = agentMemoryEntryItemId(entry);
  const before = readKnowledgeStore(storage).items.get(itemId);
  const earlier =
    before === undefined
      ? null
      : parseAgentMemoryEntry(await readKnowledgeContent(storage, before.contentHash));
  await checkEvidence(entry, earlier, input.checkEvidence);
  const ledger = readKnowledgeStore(storage);
  const current = ledger.items.get(itemId);
  if (input.expectedContentHash !== undefined && current?.contentHash !== input.expectedContentHash)
    throw new AgentMemoryError(
      "agent_memory_superseded",
      `"${entry.subject}" changed after it was read; read it again.`,
    );
  if (input.withdrawal === true)
    checkWithdrawal(
      current === undefined
        ? null
        : parseAgentMemoryEntry(await readKnowledgeContent(storage, current.contentHash)),
      entry,
    );
  if (current !== undefined) {
    const stored = parseAgentMemoryEntry(await readKnowledgeContent(storage, current.contentHash));
    if (stored !== null && sameEntry(stored, entry, input.expectedContentHash === undefined))
      return { outcome: "unchanged", itemId, version: ledger.version };
    // An open commitment ends only by its result, a newer commitment, its own close, a hand-off
    // the receiver already holds, or the withdrawal checked above; a decision or a correction on
    // its subject would otherwise end it with nothing fulfilled.
    if (
      input.withdrawal !== true &&
      stored !== null &&
      stored.kind === "commitment" &&
      (stored.dormant ?? null) === null &&
      (entry.kind === "decision" || entry.kind === "feedback" || readFromTurn(entry))
    ) {
      if (input.handoff === undefined)
        throw new AgentMemoryError(
          "agent_memory_commitment_open",
          `"${entry.subject}" holds an open commitment; record its result or a new commitment, or use another subject.`,
        );
      else if (
        entry.kind !== "decision" ||
        !(await receiverHolds(storage, stored, entry, input.handoff.receiverId))
      )
        throw new AgentMemoryError(
          "agent_memory_handoff_unmatched",
          `${input.handoff.receiverId} does not hold "${entry.subject}" as the same commitment, recorded at this hand-off; record the receiver's commitment first.`,
        );
    }
  }
  // Read again after the awaits above: a writer that read an earlier version never overwrites a
  // newer one written meanwhile.
  if (
    input.expectedContentHash !== undefined &&
    readKnowledgeStore(storage).items.get(itemId)?.contentHash !== input.expectedContentHash
  )
    throw new AgentMemoryError(
      "agent_memory_superseded",
      `"${entry.subject}" changed after it was read; read it again.`,
    );
  const bytes = serializeAgentMemoryEntry(entry);
  const contentHash = sha256(bytes);
  const requestId = `kwr_${sha256(canonicalJson([itemId, contentHash, ledger.version])).slice(7, 31)}`;
  const decision = await writeKnowledge(storage, {
    request: {
      requestId,
      origin: "lervo",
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
      return { outcome: "recorded", itemId, version: decision.version };
    case "unchanged":
      return { outcome: "unchanged", itemId, version: decision.version };
    case "rejected":
      throw new AgentMemoryError(
        "agent_memory_invalid",
        decision.failureCode === "request_invalid"
          ? decision.detail
          : "The store changed while recording; record the entry again.",
      );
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
 * An agent's current entries, or every agent's for `null`, newest first. An entry whose content
 * cannot be read or parsed is named in `unreadable`, never guessed at.
 */
export async function readAgentMemory(
  storage: KnowledgeStoreStorage,
  agentId: string | null,
): Promise<{ entries: StoredAgentMemory[]; unreadable: string[] }> {
  const ledger = readKnowledgeStore(storage);
  const entries: StoredAgentMemory[] = [];
  const unreadable: string[] = [];
  for (const item of ledger.items.values()) {
    if (item.kind !== "agent_memory") continue;
    const entry = await readKnowledgeContent(storage, item.contentHash).then(
      parseAgentMemoryEntry,
      () => null,
    );
    if (entry === null) {
      unreadable.push(item.itemId);
      continue;
    }
    if (agentId !== null && entry.agentId !== agentId) continue;
    const version = ledger.history.get(item.itemId)?.at(-1)?.version ?? ledger.version;
    entries.push({ itemId: item.itemId, contentHash: item.contentHash, entry, version });
  }
  entries.sort((left, right) => right.version - left.version);
  return { entries, unreadable };
}
