/**
 * An agent's memory entry (ADR-0693): the content of an `agent_memory` item in the knowledge store.
 * One item per agent and subject, so a later entry on a subject is a new version of the same item:
 * it merges, never adds. Text is bounded and lives in CAS; events carry only the item ID.
 */
import type { AgentMemoryDormancy } from "./agent-memory-dormancy.js";
import { agentMemorySubjectIsKey } from "./agent-memory-subject.js";
import type { Anchor } from "./anchor-check.js";
import { canonicalJson, sha256 } from "./integrity.js";
import { KNOWLEDGE_RULE_ACTIONS, type KnowledgeRuleAction } from "./knowledge-rule-profile.js";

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
 * Every event a stored commitment's wait may name. Only `room_answered` is still taken: Lervo no
 * longer watches pull requests, checks, reviews, or tags to wake an agent (ADR-0700). The others
 * stay readable, so a wait recorded before that is found and settled, never lost.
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
 * What an open commitment waits on. `room_answered` names the agent whose answer is awaited, and
 * the conversation, and no anchor; only an answer strictly after `since` ends it. `since` is when
 * the wait began: when the agent recorded it, or when the turn it was captured from started. A
 * hand-off not finished leaves the wait unchecked as `handoff_incomplete`. Any other event is a
 * retired wait (`agentMemoryWaitRetired`) and names the pull request or tag it was on.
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

/**
 * Whether the wait is on an event Lervo no longer watches (ADR-0700). It stays stored, and nothing
 * ends it, wakes its holder, or refuses a turn over it; ADR-0700 moves it to a work record.
 */
export const agentMemoryWaitRetired = (wait: AgentMemoryWait): boolean =>
  wait.event !== "room_answered";

export type AgentMemoryLevel = "agent" | "role" | "repository";

export interface AgentMemoryRise {
  role: string | null;
  sources: string[];
  shape: "procedure" | "instruction" | "fact";
  at: string;
}

/** A text another session wrote on the subject from a base that had moved (ADR-0726 decision 5). */
export interface AgentMemoryUnmergedText {
  text: string;
  kind: AgentMemoryKind;
  /** sha256 of the provider session ID that wrote it, never the ID itself. */
  sessionDigest: string | null;
  recordedAt: string;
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
  scope: {
    paths: string[];
    actions: KnowledgeRuleAction[];
    /**
     * The exact files, when they are more than `paths` holds and it names their folders instead
     * (ADR-1074). They decide what the entry is delivered on. A CLI that does not know the field
     * keeps it and delivers on the folders.
     */
    files?: string[];
  };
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
   * Set when evidence shows the entry no longer holds (ADR-0693 decision 5, ADR-0726 decision 4).
   * A dormant entry is not delivered; `lervo agent memory recall` still finds it, marked dormant.
   * For a revert, `revertCommit` is the revert itself and `revertedCommits` the result's commits it
   * undid; reverting that revert wakes the entry. `superseded` names the entry that reversed it,
   * `paths_gone` the paths the base branch deleted (their return wakes it), `unused` the
   * sessions its text reached with no acknowledgement, and `outdated` what showed two judgments that
   * it is out of date (ADR-1071).
   */
  dormant?: AgentMemoryDormancy | null;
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
  /**
   * Texts written on the subject from a base this version had already moved past, kept beside
   * `text` and delivered with it until the agent writes them as one: a write based on this version
   * clears them. Absent or empty when the entry has one text.
   */
  unmerged?: AgentMemoryUnmergedText[] | null;
  /**
   * `paths` when Lervo named the subject from the entry's paths, because the agent named none;
   * `agent` when the agent named it. Set when the item is created and kept by every later version,
   * so only a subject Lervo named is joined by paths alone (`agent-memory-subject`). Absent only on
   * an item no writer has said it of: written before the field, or captured rather than recorded.
   */
  subjectFrom?: "paths" | "agent";
  /**
   * `answered_turn` when the entry names no file itself and its `scope.paths` are those of the turn
   * the owner answered: they bring it to an edit, and their absence says nothing about it. Absent
   * when whoever wrote the entry named the paths.
   */
  pathsFrom?: "answered_turn";
  recordedAt: string;
}

/** Whether the entry stops holding once every path in its scope is gone (ADR-0726 decision 4). */
export function agentMemoryHoldsByItsPaths(entry: AgentMemoryEntry): boolean {
  return (
    entry.kind !== "commitment" && entry.scope.paths.length > 0 && entry.pathsFrom === undefined
  );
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
/** Exact files a scope holds beside its folders; a larger change keeps its folders alone. */
export const AGENT_MEMORY_FILE_LIMIT = 512;
const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
const WORKSPACE_ID = /^wsp_[a-f0-9]{24}$/u;
const DIGEST = /^sha256:[a-f0-9]{64}$/u;
const ACTIONS: readonly KnowledgeRuleAction[] = KNOWLEDGE_RULE_ACTIONS;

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

const repositoryRelative = (path: unknown) =>
  typeof path === "string" && path.length > 0 && !path.startsWith("/");

/** Why `entry` is not a well-formed entry, or null when it is. Evidence is checked separately. */
export function agentMemoryEntryProblem(entry: AgentMemoryEntry): string | null {
  if (entry.schemaVersion !== 1) return "An entry is schema version 1.";
  if (!AGENT_ID.test(entry.agentId)) return "agentId is a Lervo agent ID.";
  if (entry.workspaceId !== null && !WORKSPACE_ID.test(entry.workspaceId))
    return "workspaceId is a Lervo conversation ID.";
  if (!agentMemorySubjectIsKey(entry.subject))
    return "A subject is a short lowercase key, such as knowledge-store/schema-21.";
  if (!AGENT_MEMORY_KINDS.includes(entry.kind))
    return `kind is one of ${AGENT_MEMORY_KINDS.join(", ")}.`;
  const textProblem = agentMemoryTextProblem(entry.text);
  if (textProblem !== null) return textProblem;
  const unmergedProblem = agentMemoryUnmergedProblem(entry.unmerged ?? []);
  if (unmergedProblem !== null) return unmergedProblem;
  if (entry.scope.actions.some((action) => !ACTIONS.includes(action)))
    return `A scope action is one of ${ACTIONS.join(", ")}.`;
  const { files } = entry.scope;
  if ([...entry.scope.paths, ...(files ?? [])].some((path) => !repositoryRelative(path)))
    return "A scope path is repository-relative.";
  if (files !== undefined && (files.length === 0 || files.length > AGENT_MEMORY_FILE_LIMIT))
    return `A scope names 1 to ${AGENT_MEMORY_FILE_LIMIT} exact files, or none.`;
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
  if (entry.closesOn.length > 0 && entry.kind !== "commitment")
    return "Only a commitment names what closes it.";
  if (entry.turnEndedAt !== undefined && !Number.isFinite(Date.parse(entry.turnEndedAt)))
    return "turnEndedAt is a time.";
  if (entry.subjectFrom !== undefined && !["paths", "agent"].includes(entry.subjectFrom))
    return "subjectFrom is paths or agent.";
  if (entry.pathsFrom !== undefined && entry.pathsFrom !== "answered_turn")
    return "pathsFrom is answered_turn or absent.";
  const waitProblem = agentMemoryWaitProblem(entry);
  if (waitProblem !== null) return waitProblem;
  const riseProblem = agentMemoryRiseProblem(entry);
  if (riseProblem !== null) return riseProblem;
  if (entry.kind === "result" && !entry.source.evidence.some(provesResult))
    return "A result names a commit, a pull request, a tag, or a done plan item as evidence.";
  return null;
}

function agentMemoryTextProblem(text: string): string | null {
  if (text.trim().length === 0 || text.trim() !== text) return "text is non-empty and trimmed.";
  return [...text].length > AGENT_MEMORY_TEXT_LIMIT
    ? `text is at most ${AGENT_MEMORY_TEXT_LIMIT} characters.`
    : null;
}

function agentMemoryUnmergedProblem(unmerged: readonly AgentMemoryUnmergedText[]): string | null {
  if (unmerged.length > AGENT_MEMORY_LIST_LIMIT)
    return `An entry keeps at most ${AGENT_MEMORY_LIST_LIMIT} unmerged texts; write them as one.`;
  for (const other of unmerged) {
    const problem = agentMemoryTextProblem(other.text);
    if (problem !== null) return `An unmerged ${problem}`;
    if (!AGENT_MEMORY_KINDS.includes(other.kind))
      return `An unmerged text's kind is one of ${AGENT_MEMORY_KINDS.join(", ")}.`;
    if (other.sessionDigest !== null && !DIGEST.test(other.sessionDigest))
      return "A source digest is a sha256 digest.";
    if (!Number.isFinite(Date.parse(other.recordedAt))) return "An unmerged text names its time.";
  }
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
    (value.scope.files !== undefined && !Array.isArray(value.scope.files)) ||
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

/** The agent a stored `decision` of CLI 0.80.0 handed its commitment to, or null. */
export function agentMemoryHandedTo(entry: AgentMemoryEntry): string | null {
  return entry.kind === "decision" ? (HANDED_TO.exec(entry.text)?.[1] ?? null) : null;
}
