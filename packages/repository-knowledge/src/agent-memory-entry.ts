/**
 * An agent's memory entry (ADR-0693): the content of an `agent_memory` item in the knowledge store.
 * One item per agent and subject, so a later entry on a subject is a new version of the same item:
 * it merges, never adds. Text is bounded and lives in CAS; events carry only the item ID.
 */
import type { Anchor } from "./anchor-check.js";
import { canonicalJson, sha256 } from "./integrity.js";
import type { KnowledgeRuleAction } from "./knowledge-rule-profile.js";

/** A result, a decision, a correction the agent received, or what it promised to do. */
export type AgentMemoryKind = "result" | "decision" | "feedback" | "commitment";
export const AGENT_MEMORY_KINDS: readonly AgentMemoryKind[] = [
  "result",
  "decision",
  "feedback",
  "commitment",
];

/** Where an entry came from: the agent's own record, capture from its turn, or an observation. */
/** `rise` is a lesson that rose from several agents' entries (ADR-0693 decision 8). */
export type AgentMemoryOrigin =
  "agent_record" | "turn_capture" | "observed" | "owner_feedback" | "rise";

/**
 * A piece of evidence an entry rests on. `commit`, `pull_request`, `tag`, and a `done` plan item
 * can prove a result; a file can only support a decision or feedback.
 */
export type AgentMemoryEvidence =
  | { kind: "commit"; sha: string }
  | { kind: "pull_request"; repository: string; number: number }
  | { kind: "plan_item"; itemId: string }
  | { kind: "tag"; name: string }
  | { kind: "file"; path: string; sha256: string };

/**
 * The events a commitment can wait on (ADR-0696, "The event a commitment waits on is the agent's
 * next turn"). The names are ADR-0696's, so the gate and event resume read the same values.
 */
export const AGENT_MEMORY_WAIT_EVENTS = [
  "ci_completed",
  "review_commented",
  "pr_merged",
  "pr_closed",
  "tag_published",
  "room_answered",
] as const;
export type AgentMemoryWaitEvent = (typeof AGENT_MEMORY_WAIT_EVENTS)[number];

/**
 * What an open commitment waits on: an event and the anchor it happens on, such as `ci_completed`
 * on a pull request and its head. `room_answered` names the agent whose answer is awaited, and the
 * conversation, instead of an anchor. `since` is when the wait began: when the agent recorded it,
 * or when the turn it was captured from started. Only `review_commented` and `room_answered` are
 * events, so only one strictly after `since` ends the wait, never a holder's own comment while it
 * held the commitment. The rest are states and end it once they hold, whenever
 * that happened (ADR-0696): `ci_completed` once the pull request's current head, or the anchor's
 * `commit` when it names one, has at least one check and every check finished, so neither a run
 * on an older head nor a head with no checks yet ends it; `pr_merged`, `pr_closed` (closed
 * without merging), and `tag_published` once the pull request or tag is so.
 * A hand-off not finished leaves the wait unchecked as `handoff_incomplete`; the full rules are in
 * the commitment-waits specification.
 */
export interface AgentMemoryWait {
  event: AgentMemoryWaitEvent;
  anchor: Anchor | null;
  /** For `room_answered`: the agent whose answer is awaited. */
  fromAgentId: string | null;
  /** For `room_answered`: the conversation the answer comes in, when known. */
  conversationId: string | null;
  since: string;
}

export type AgentMemoryLevel = "agent" | "role" | "repository";

export interface AgentMemoryRise {
  role: string | null;
  sources: string[];
  shape: "procedure" | "instruction" | "fact";
  at: string;
}

export interface AgentMemoryEntry {
  schemaVersion: 1;
  agentId: string;
  /** The conversation the entry came from, when the session named one. */
  workspaceId: string | null;
  subject: string;
  kind: AgentMemoryKind;
  text: string;
  /** Reads and actions the entry is about, as owner rules scope them; empty is unscoped. */
  scope: { paths: string[]; actions: KnowledgeRuleAction[] };
  source: {
    origin: AgentMemoryOrigin;
    /** sha256 of the provider session ID, never the ID itself. */
    sessionDigest: string | null;
    /** The turn's work digest, for an entry captured from it. */
    workDigest: string | null;
    evidence: AgentMemoryEvidence[];
  };
  /** The live state the entry is about; delivery marks it stale when one moved. */
  anchors: Anchor[];
  /** For a commitment: what closes it, such as a merge or a plan item. */
  closesOn: Anchor[];
  /**
   * For a commitment: what it waits on, or absent when it waits on nothing. A commitment without
   * a wait, or whose awaited event already happened, is actionable (ADR-0696).
   */
  waitsOn?: AgentMemoryWait | null;
  /**
   * Set when the owner rules in force, by `ruleSetDigest`, decide differently (ADR-0693, "Against
   * canon"): the entry is held back from delivery and named to its agent to supersede.
   */
  heldAgainstCanon?: { ruleIds: string[]; ruleSetDigest: string; checkedAt: string } | null;
  /**
   * Set when evidence shows the entry no longer holds (ADR-0693 decision 5), such as a result a
   * revert undid. A dormant entry is not delivered; `lervo agent memory recall` still finds it,
   * marked dormant. For a revert, `revertCommit` is the revert itself and `revertedCommits` the
   * result's commits it undid; reverting that revert wakes the entry.
   */
  dormant?:
    | { reason: "reverted"; revertCommit: string; revertedCommits: string[]; at: string }
    | { reason: "retired"; at: string }
    | null;
  /** `agent` when written; `role` and `repository` only after it rises (ADR-0693 decision 8). */
  level: AgentMemoryLevel;
  /**
   * For a risen entry: the role it holds across (null at `repository`), the entries it rose from,
   * and whether it reads as a procedure, a standing instruction, or a fact. `agentId` is then the
   * first source's agent, kept for provenance.
   */
  rise?: AgentMemoryRise | null;
  /**
   * For an entry captured from a turn: when that turn ended, which can be long before the entry was
   * recorded. Absent on an entry captured before it was kept.
   */
  turnEndedAt?: string;
  recordedAt: string;
}

/**
 * When what the entry says was said, in milliseconds: the end of the turn it was captured from, else
 * when it was recorded. A rewrite that keeps a captured entry's content, such as the check against
 * the owner rules, moves `recordedAt` but not this.
 */
export function agentMemorySaidAt(entry: AgentMemoryEntry): number {
  return Date.parse(
    entry.source.origin === "turn_capture"
      ? (entry.turnEndedAt ?? entry.recordedAt)
      : entry.recordedAt,
  );
}

export const AGENT_MEMORY_TEXT_LIMIT = 600;
export const AGENT_MEMORY_LIST_LIMIT = 16;
const SUBJECT = /^[a-z0-9][a-z0-9._/-]{0,79}$/u;
const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
const WORKSPACE_ID = /^wsp_[a-f0-9]{24}$/u;
const DIGEST = /^sha256:[a-f0-9]{64}$/u;
const ACTIONS: readonly KnowledgeRuleAction[] = ["edit", "commit", "push", "merge", "claim"];

export class AgentMemoryEntryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentMemoryEntryError";
  }
}

/** The item of an agent's entry on a subject: the same agent and subject is the same item. */
export function agentMemoryItemId(agentId: string, subject: string): string {
  return `memory_${sha256(`${agentId}\n${subject}`).slice("sha256:".length, "sha256:".length + 24)}`;
}

/** Why `entry` is not a well-formed entry, or null when it is. Evidence is checked separately. */
export function agentMemoryEntryProblem(entry: AgentMemoryEntry): string | null {
  if (entry.schemaVersion !== 1) return "An entry is schema version 1.";
  if (!AGENT_ID.test(entry.agentId)) return "agentId is a Lervo agent ID.";
  if (entry.workspaceId !== null && !WORKSPACE_ID.test(entry.workspaceId))
    return "workspaceId is a Lervo conversation ID.";
  if (!SUBJECT.test(entry.subject))
    return "A subject is a short lowercase key, such as knowledge-store/schema-21.";
  if (!AGENT_MEMORY_KINDS.includes(entry.kind))
    return `kind is one of ${AGENT_MEMORY_KINDS.join(", ")}.`;
  const text = entry.text.trim();
  if (text.length === 0 || text !== entry.text) return "text is non-empty and trimmed.";
  if ([...text].length > AGENT_MEMORY_TEXT_LIMIT)
    return `text is at most ${AGENT_MEMORY_TEXT_LIMIT} characters.`;
  if (entry.scope.actions.some((action) => !ACTIONS.includes(action)))
    return `A scope action is one of ${ACTIONS.join(", ")}.`;
  if (entry.scope.paths.some((path) => path.length === 0 || path.startsWith("/")))
    return "A scope path is repository-relative.";
  const lists = [
    entry.scope.paths,
    entry.scope.actions,
    entry.source.evidence,
    entry.anchors,
    entry.closesOn,
  ];
  if (lists.some((list) => list.length > AGENT_MEMORY_LIST_LIMIT))
    return `An entry names at most ${AGENT_MEMORY_LIST_LIMIT} of each.`;
  for (const digest of [entry.source.sessionDigest, entry.source.workDigest])
    if (digest !== null && !DIGEST.test(digest)) return "A source digest is a sha256 digest.";
  if (entry.turnEndedAt !== undefined && !Number.isFinite(Date.parse(entry.turnEndedAt)))
    return "turnEndedAt is a time.";
  if (entry.closesOn.length > 0 && entry.kind !== "commitment")
    return "Only a commitment names what closes it.";
  const waitProblem = agentMemoryWaitProblem(entry);
  if (waitProblem !== null) return waitProblem;
  const riseProblem = agentMemoryRiseProblem(entry);
  if (riseProblem !== null) return riseProblem;
  if (entry.kind === "result" && !entry.source.evidence.some(provesResult))
    return "A result names a commit, a pull request, a tag, or a done plan item as evidence.";
  return null;
}

const MEMORY_ID = /^memory_[a-f0-9]{24}$/u;

/** Only a lesson rises, from at least two entries, and an agent-level entry carries no rise. */
function agentMemoryRiseProblem(entry: AgentMemoryEntry): string | null {
  const rise = entry.rise ?? null;
  if (entry.level === "agent") return rise === null ? null : "An agent's own entry has not risen.";
  if (rise === null) return "A risen entry names what it rose from.";
  if (entry.kind !== "decision" && entry.kind !== "feedback")
    return "Only a decision or feedback rises.";
  if (entry.anchors.length > 0) return "An entry tied to one event does not rise.";
  if ((entry.level === "role") !== (rise.role !== null))
    return "A role entry names its role, and a repository entry none.";
  if (rise.sources.length < 2 || rise.sources.some((id) => !MEMORY_ID.test(id)))
    return "A risen entry rose from at least two entries.";
  if (!["procedure", "instruction", "fact"].includes(rise.shape))
    return "A risen entry reads as a procedure, an instruction, or a fact.";
  return null;
}

/** The item of a risen lesson: its level, its role, and its subject. */
export function agentMemoryRiseItemId(
  level: "role" | "repository",
  role: string | null,
  subject: string,
): string {
  return `memory_${sha256(`${level}\n${role ?? ""}\n${subject}`).slice("sha256:".length, "sha256:".length + 24)}`;
}

/** The item an entry is a version of: its agent's and subject's, or its level's for a lesson. */
export function agentMemoryEntryItemId(
  entry: Pick<AgentMemoryEntry, "agentId" | "subject" | "level" | "rise">,
): string {
  return entry.level === "agent"
    ? agentMemoryItemId(entry.agentId, entry.subject)
    : agentMemoryRiseItemId(entry.level, entry.rise?.role ?? null, entry.subject);
}

/** Whether an agent of `role` receives `entry`: its own, its role's, or the repository's. */
export function agentMemoryReaches(
  entry: Pick<AgentMemoryEntry, "agentId" | "level" | "rise">,
  agentId: string,
  role: string | null,
): boolean {
  if (entry.level === "repository") return true;
  if (entry.level === "role") return role !== null && entry.rise?.role === role;
  return entry.agentId === agentId;
}

function agentMemoryWaitProblem(entry: AgentMemoryEntry): string | null {
  const wait = entry.waitsOn ?? null;
  if (wait === null) return null;
  if (entry.kind !== "commitment") return "Only a commitment waits on an event.";
  if (!AGENT_MEMORY_WAIT_EVENTS.includes(wait.event))
    return `A wait is on one of ${AGENT_MEMORY_WAIT_EVENTS.join(", ")}.`;
  if (!Number.isFinite(Date.parse(wait.since))) return "A wait names when it began.";
  if (wait.event === "room_answered")
    return wait.fromAgentId !== null && AGENT_ID.test(wait.fromAgentId) && wait.anchor === null
      ? wait.conversationId === null || WORKSPACE_ID.test(wait.conversationId)
        ? null
        : "A wait's conversation is a Lervo conversation ID."
      : "A wait for an answer names the agent it waits on, and no anchor.";
  const anchored =
    wait.event === "tag_published"
      ? wait.anchor?.kind === "tag"
      : wait.anchor?.kind === "pull_request";
  return anchored && wait.fromAgentId === null
    ? null
    : `A wait on ${wait.event} names its ${wait.event === "tag_published" ? "tag" : "pull request"}.`;
}

/**
 * What one check of a wait found: whether the awaited event happened, or why the check could not
 * finish. A check that could not finish is never read as either answer.
 */
export type AgentMemoryWaitCheck = { happened: boolean } | { unchecked: string };

/**
 * Whether an open commitment can be acted on now (ADR-0696): it waits on nothing, or the event it
 * waits on already happened. An unchecked wait keeps it waiting, so the gate never refuses a turn
 * on a wait it could not check; the caller keeps the check to name the wait as unchecked.
 */
export function agentMemoryCommitmentState(
  entry: AgentMemoryEntry,
  check: (wait: AgentMemoryWait) => AgentMemoryWaitCheck,
): "actionable" | "waiting" | "not_commitment" {
  if (entry.kind !== "commitment") return "not_commitment";
  const wait = entry.waitsOn ?? null;
  if (wait === null) return "actionable";
  const found = check(wait);
  return "happened" in found && found.happened ? "actionable" : "waiting";
}

/** Whether `evidence` is of a kind that can prove a result once verified. */
export function provesResult(evidence: AgentMemoryEvidence): boolean {
  return evidence.kind !== "file";
}

export function serializeAgentMemoryEntry(entry: AgentMemoryEntry): Uint8Array {
  return new TextEncoder().encode(`${canonicalJson(entry)}\n`);
}

/** The entry in `bytes`, or null when it is not a well-formed one; nothing is guessed at. */
export function parseAgentMemoryEntry(bytes: Uint8Array): AgentMemoryEntry | null {
  let value: AgentMemoryEntry;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes)) as AgentMemoryEntry;
  } catch {
    return null;
  }
  if (
    value === null ||
    typeof value !== "object" ||
    typeof value.text !== "string" ||
    typeof value.scope !== "object" ||
    value.scope === null ||
    !Array.isArray(value.scope.paths) ||
    !Array.isArray(value.scope.actions) ||
    typeof value.source !== "object" ||
    value.source === null ||
    !Array.isArray(value.source.evidence) ||
    !Array.isArray(value.anchors) ||
    !Array.isArray(value.closesOn) ||
    !["agent", "role", "repository"].includes(value.level) ||
    typeof value.recordedAt !== "string"
  )
    return null;
  return agentMemoryEntryProblem(value) === null ? value : null;
}

const HANDED_TO = /^Handed to (agt_[a-f0-9]{24})\.$/u;

/**
 * The text of a giver's `decision` after `lervo agent commitment hand` (ADR-0696): it names the
 * receiver, and the version's `recordedAt` is the hand-off time, so event resume follows the
 * chain of holders back without a new field.
 */
export function agentMemoryHandOffText(receiverId: string): string {
  return `Handed to ${receiverId}.`;
}

/** The agent a `decision` handed its commitment to, or null when it is no hand-off. */
export function agentMemoryHandedTo(entry: AgentMemoryEntry): string | null {
  return entry.kind === "decision" ? (HANDED_TO.exec(entry.text)?.[1] ?? null) : null;
}

/**
 * The text of the `decision` `lervo agent commitment withdraw` writes over a commitment Lervo
 * captured from a turn that held none (ADR-0696): the item stops being a commitment, so no gate
 * counts it, and its history keeps the captured version.
 */
export const AGENT_MEMORY_WITHDRAWN_TEXT = "Withdrawn: not a commitment.";
