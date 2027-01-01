/**
 * What of an agent's memory reaches its session, and when (ADR-0693 decision 3): subject lines at
 * session start, ordered by relevance, within a share of the start budget; an entry's text with
 * the read or action its scope matches, or when the prompt names its subject or one of its
 * anchors, once per session. Every line says it is non-canonical, and an entry whose anchor moved
 * arrives marked stale with the current state beside it. Pure: callers read the store and the
 * anchors' states.
 */
import { KNOWLEDGE_EVENT_ITEM_LIMIT } from "@lervo/schemas";

import { type AgentMemoryEntry } from "./agent-memory-entry.js";
import { agentMemoryCloseness, agentMemoryPathCloseness } from "./agent-memory-closeness.js";
import { isJudgedLesson, judgedFirst } from "./agent-memory-judged.js";
import { agentMemoryUnmergedLines } from "./agent-memory-unmerged.js";
import {
  agentMemoryMark,
  heldAgainstCanon,
  type AgentMemoryAnchorView,
} from "./agent-memory-marks.js";
import { anchorKey, type Anchor } from "./anchor-check.js";
import type { KnowledgeDeliveryTrigger } from "./knowledge-delivery-scope.js";
import { KNOWLEDGE_ACTION_CHARACTERS } from "./knowledge-delivery-selection.js";

export {
  agentMemoryOutdatedNote,
  agentMemoryWaitLabel,
  anchorLabel,
  heldAgainstCanon,
  type AgentMemoryAnchorView,
} from "./agent-memory-marks.js";

export interface DeliverableAgentMemory {
  itemId: string;
  contentHash: string;
  version: number;
  entry: AgentMemoryEntry;
  /** Why the check against canon has not settled this entry yet, when it has not. */
  canonUnchecked?: string;
}

/** An entry no check against the owner rules settled says so, never passing as checked. */
function canonNote(stored: DeliverableAgentMemory): string {
  return stored.canonUnchecked === undefined
    ? ""
    : ` (unchecked against owner rules: ${stored.canonUnchecked})`;
}

export interface AgentMemoryLoad {
  itemId: string;
  form: "subject" | "text";
  anchors: "none" | "current" | "stale" | "unknown";
}

export interface AgentMemorySelection {
  text: string;
  selectedMemoryIds: string[];
  loadedMemory: AgentMemoryLoad[];
  omittedMemory: {
    itemId: string;
    reason: "character_limit" | "not_applicable" | "against_canon";
  }[];
  /** Item ID to the content hash whose text this delivery gave. */
  deliveredText: Record<string, string>;
}

/**
 * At session start, memory takes at most this many characters: about five entries' text at their
 * median length (ADR-0726 decision 2).
 */
export const AGENT_MEMORY_START_SHARE = 1_500;
/**
 * The most memory one call carries: twice what a call's rules get, since a file can hold several
 * lessons of its own and each has to be there when the file is written (ADR-1074). A lesson for a
 * folder above the file is held to what the caller gives it.
 */
export const AGENT_MEMORY_CALL_CHARACTERS = 2 * KNOWLEDGE_ACTION_CHARACTERS;
/** At most this many entries come back on one prompt. */
export const AGENT_MEMORY_RECALL_LIMIT = 3;
const START_HEADER =
  "Your memory (non-canonical, your own earlier work; check it against the current state):";
const TEXT_HEADER = "From your memory (non-canonical; check it against the current state):";
/** Every delivered entry says how to count it as used (ADR-0726 decision 3). */
export const AGENT_MEMORY_ACK_LINE =
  "When one of these changed what you did, say so: `lervo knowledge ack --applied-memory <memory-id>`.";

/**
 * ADR-0701's entries from work-record fields, a result per closed item and a verdict's feedback.
 * The record already holds both, so a session's start shows none of them (ADR-0726).
 */
function fromWorkRecordFields(entry: AgentMemoryEntry): boolean {
  return (
    entry.source.origin === "observed" &&
    ((entry.kind === "result" && entry.subject.startsWith("plan/")) ||
      (entry.kind === "feedback" && entry.subject.startsWith("review/")))
  );
}

const EMPTY: AgentMemorySelection = {
  text: "",
  selectedMemoryIds: [],
  loadedMemory: [],
  omittedMemory: [],
  deliveredText: {},
};

/** The entry's anchors as one view: stale when any moved, unknown when any could not be checked. */
export function agentMemoryAnchorView(
  entry: AgentMemoryEntry,
  states: ReadonlyMap<string, AgentMemoryAnchorView>,
): AgentMemoryLoad["anchors"] & string {
  if (entry.anchors.length === 0) return "none";
  const views = entry.anchors.map((anchor) => states.get(anchorKey(anchor))?.state ?? "unknown");
  if (views.includes("stale")) return "stale";
  return views.includes("unknown") ? "unknown" : "current";
}

/** Whether evidence put the entry to rest (ADR-0693 decision 5); it is never delivered. */
function dormant(entry: AgentMemoryEntry): boolean {
  return (entry.dormant ?? null) !== null;
}

/**
 * Session start: subject lines only, open commitments first, then entries from the session's own
 * conversation, then the newest. They fill `share` characters, never past `characterLimit`.
 */
export function selectAgentMemoryAtStart(input: {
  entries: readonly DeliverableAgentMemory[];
  states: ReadonlyMap<string, AgentMemoryAnchorView>;
  conversationId: string | null;
  characterLimit: number;
  share?: number;
  /** The files the session's work touches, such as its worktree's changes against `main`. */
  relevantPaths?: readonly string[];
}): AgentMemorySelection {
  const relevant = input.relevantPaths ?? [];
  const touches = (stored: DeliverableAgentMemory) =>
    agentMemoryPathCloseness(stored.entry.scope, relevant) !== null;
  // A lesson from a judgment is for its files: a start that touches none leaves it for the edit that does.
  const awake = input.entries.filter(
    (stored) =>
      !dormant(stored.entry) &&
      !fromWorkRecordFields(stored.entry) &&
      (!isJudgedLesson(stored.entry) || touches(stored)),
  );
  if (awake.length === 0) return EMPTY;
  // A commitment that waits on nothing first, a waiting one next, then entries on the files the
  // session's work touches, then this conversation's, then the newest. An entry canon holds back
  // comes first, so its agent supersedes it.
  const rank = (stored: DeliverableAgentMemory) =>
    heldAgainstCanon(stored.entry)
      ? -1
      : stored.entry.kind === "commitment"
        ? (stored.entry.waitsOn ?? null) === null
          ? 0
          : 1
        : touches(stored)
          ? 2
          : input.conversationId !== null && stored.entry.workspaceId === input.conversationId
            ? 3
            : 4;
  const ordered = [...awake].sort(
    (left, right) => rank(left) - rank(right) || right.version - left.version,
  );
  const limit = Math.min(input.share ?? AGENT_MEMORY_START_SHARE, input.characterLimit);
  return textSelection(
    ordered,
    input.states,
    () => limit,
    {},
    { header: START_HEADER, atStart: true },
  );
}

/** What memory a session was given, by item, each with the content hash of the text. */
export interface AgentMemoryGiven {
  /** Since the provider's context last began. */
  readonly delivered: Readonly<Record<string, string>>;
  /** In the contexts of the session before this one, which its summary may still carry. */
  readonly before: Readonly<Record<string, string>>;
}

/** Whether the call may only look at its files: a read, or a program that may write nothing. */
const mayOnlyLook = (trigger: KnowledgeDeliveryTrigger) =>
  trigger.kind === "read" || (trigger.kind === "write" && trigger.possible === true);

/** Whether a handoff gave the session this entry's subject line, so it is another agent's. */
function handedOver(stored: DeliverableAgentMemory, delivered: Readonly<Record<string, string>>) {
  return delivered[stored.itemId]?.startsWith("subject:") === true;
}

/**
 * Chooses from `candidates` in their order. Only the first `KNOWLEDGE_EVENT_ITEM_LIMIT` are
 * selected, so the delivery's record names each selected, loaded, and omitted entry within the
 * contract; this delivery names none of the rest. At session start they are the lowest ranked,
 * so no start names them while the ranking holds, and the start share holds far fewer subject
 * lines than the limit. A read, action, or prompt chooses only from the entries it matches, so one
 * of them can still bring such an entry's text (pli_dcd2902f).
 */
function textSelection(
  candidates: readonly DeliverableAgentMemory[],
  states: ReadonlyMap<string, AgentMemoryAnchorView>,
  /** The length the whole text may reach once the entry is in it. */
  limitOf: (stored: DeliverableAgentMemory) => number,
  delivered: Readonly<Record<string, string>>,
  options: { readonly header: string; readonly atStart: boolean } = {
    header: TEXT_HEADER,
    atStart: false,
  },
): AgentMemorySelection {
  const header = options.header;
  const chosen = candidates.slice(0, KNOWLEDGE_EVENT_ITEM_LIMIT);
  if (chosen.length === 0) return EMPTY;
  const blocks: string[] = [];
  const loaded: AgentMemoryLoad[] = [];
  const omitted: AgentMemorySelection["omittedMemory"] = [];
  const deliveredText: Record<string, string> = {};
  let used = header.length + 1 + AGENT_MEMORY_ACK_LINE.length;
  for (const stored of chosen) {
    // Canon wins over memory: a held entry's text reaches no one. At session start its agent is
    // still told its subject, held, so it supersedes it (ADR-0693, "Against canon").
    const characterLimit = limitOf(stored);
    const held = heldAgainstCanon(stored.entry);
    if (held && !options.atStart) {
      omitted.push({ itemId: stored.itemId, reason: "against_canon" });
      continue;
    }
    // A handed-over entry's text arrives as for the agent's own (ADR-0693), saying whose it is.
    const whose = handedOver(stored, delivered) ? ` (handed over: ${stored.entry.agentId}'s)` : "";
    const line = `- ${stored.entry.kind} ${stored.entry.subject}${whose}${canonNote(stored)}${agentMemoryMark(stored.entry, states)}`;
    // Texts another session kept beside this one follow it, so its agent writes them as one.
    const text = [
      `${line}: ${stored.entry.text} [${stored.itemId}]`,
      ...agentMemoryUnmergedLines(stored.entry),
    ].join("\n");
    const subject = `${line} [${stored.itemId}]`;
    // At session start an entry whose text no longer fits is named by its subject line while room
    // is left (ADR-0726 decision 2); it can be recalled by that subject.
    const block =
      !held && used + 1 + text.length <= characterLimit
        ? text
        : (held || options.atStart) && used + 1 + subject.length <= characterLimit
          ? subject
          : null;
    if (block === null) {
      omitted.push({ itemId: stored.itemId, reason: "character_limit" });
      continue;
    }
    used += 1 + block.length;
    blocks.push(block);
    loaded.push({
      itemId: stored.itemId,
      form: block === text ? "text" : "subject",
      anchors: agentMemoryAnchorView(stored.entry, states),
    });
    if (block === text) deliveredText[stored.itemId] = stored.contentHash;
  }
  return {
    text: blocks.length === 0 ? "" : [header, ...blocks, AGENT_MEMORY_ACK_LINE].join("\n"),
    selectedMemoryIds: chosen.map((stored) => stored.itemId),
    loadedMemory: loaded,
    omittedMemory: omitted,
    deliveredText,
  };
}

/**
 * Whether a read or action of `trigger` selects `stored`: awake, in scope, and not yet given in
 * its current version. An agent's own lesson for a whole folder came with the first look inside it.
 * After the context is emptied another look does not bring it again: a write there does (ADR-1074).
 * It needs neither the entry's anchors nor its check against canon, so a
 * reader can find what a call selects first and read only that much state (ADR-0726).
 */
export function agentMemorySelectedBy(
  stored: Pick<DeliverableAgentMemory, "itemId" | "contentHash" | "entry">,
  trigger: KnowledgeDeliveryTrigger,
  given: AgentMemoryGiven,
): boolean {
  if (dormant(stored.entry) || given.delivered[stored.itemId] === stored.contentHash) return false;
  const closeness = agentMemoryCloseness(stored.entry, trigger);
  if (closeness !== "above") return closeness !== null;
  return !(
    mayOnlyLook(trigger) &&
    given.before[stored.itemId] === stored.contentHash &&
    !isJudgedLesson(stored.entry)
  );
}

/**
 * Before a read or action: the text of entries whose scope matches, once per context. The room is
 * short, so entries on the very files come before those on a folder above them (ADR-1074), and
 * among each what a review sent back comes first, since that is what repeats (ADR-0885). One on
 * a folder is taken only while the whole text stays within `aboveCharacterLimit`.
 */
export function selectAgentMemoryForAction(input: {
  entries: readonly DeliverableAgentMemory[];
  states: ReadonlyMap<string, AgentMemoryAnchorView>;
  trigger: KnowledgeDeliveryTrigger;
  given: AgentMemoryGiven;
  characterLimit: number;
  aboveCharacterLimit: number;
}): AgentMemorySelection {
  const { trigger, given, characterLimit } = input;
  const aboveLimit = Math.min(characterLimit, input.aboveCharacterLimit);
  const chosen = judgedFirst(
    input.entries.filter((stored) => agentMemorySelectedBy(stored, trigger, given)),
  );
  const itself = ({ entry }: DeliverableAgentMemory) =>
    agentMemoryCloseness(entry, trigger) === "itself";
  const ordered = [...chosen.filter(itself), ...chosen.filter((stored) => !itself(stored))];
  const limitOf = (stored: DeliverableAgentMemory) =>
    itself(stored) ? characterLimit : aboveLimit;
  return textSelection(ordered, input.states, limitOf, given.delivered);
}

/** Whether the prompt names `anchor`: the same pull request, a prefix of its plan item, its tag. */
function anchorNamed(anchor: Anchor, named: readonly Anchor[], tokens: ReadonlySet<string>) {
  switch (anchor.kind) {
    case "pull_request":
      return named.some(
        (other) =>
          other.kind === "pull_request" &&
          other.number === anchor.number &&
          other.repository.toLowerCase() === anchor.repository.toLowerCase(),
      );
    case "plan_item":
      return named.some(
        (other) => other.kind === "plan_item" && anchor.itemId.startsWith(other.itemId),
      );
    case "tag":
      return named.some((other) => other.kind === "tag" && other.name === anchor.name);
    case "file":
      return tokens.has(anchor.path);
  }
}

/** Whether the prompt names a commit the entry rests on, by an abbreviated ID of 7 or more. */
function commitNamed(entry: AgentMemoryEntry, tokens: ReadonlySet<string>): boolean {
  const commits = entry.source.evidence.flatMap((item) =>
    item.kind === "commit" ? [item.sha] : [],
  );
  return [...tokens].some(
    (token) => /^[0-9a-f]{7,40}$/u.test(token) && commits.some((sha) => sha.startsWith(token)),
  );
}

/**
 * On a prompt, by structure only, never by keyword: entries whose subject the prompt names as a
 * whole token, or that hold an anchor, a commit, or a path the prompt names. At most
 * `AGENT_MEMORY_RECALL_LIMIT`, newest first.
 */
export function selectAgentMemoryRecall(input: {
  entries: readonly DeliverableAgentMemory[];
  states: ReadonlyMap<string, AgentMemoryAnchorView>;
  prompt: string;
  promptAnchors: readonly Anchor[];
  delivered: Readonly<Record<string, string>>;
  characterLimit: number;
}): AgentMemorySelection {
  const tokens = new Set(
    input.prompt
      .split(/[\s`'"(),;!?]+/u)
      .map((token) => token.replace(/[.:]+$/u, ""))
      .filter((token) => token !== ""),
  );
  const chosen = input.entries
    .filter(
      (stored) => !dormant(stored.entry) && input.delivered[stored.itemId] !== stored.contentHash,
    )
    .filter(
      (stored) =>
        tokens.has(stored.entry.subject) ||
        commitNamed(stored.entry, tokens) ||
        stored.entry.anchors.some((anchor) => anchorNamed(anchor, input.promptAnchors, tokens)),
    )
    .sort((left, right) => right.version - left.version)
    .slice(0, AGENT_MEMORY_RECALL_LIMIT);
  return textSelection(chosen, input.states, () => input.characterLimit, input.delivered);
}

const HANDOFF_HEADER =
  "Other agents' memory on what this names (non-canonical, theirs; read one with `lervo agent memory show --agent <agent> <subject>`):";

/**
 * Handoff (ADR-0693 decision 3): when a prompt hands this agent work that other agents hold
 * entries for, by an anchor or a subject it names, the session gets those entries' subject lines
 * with their agent and source, never their text. Once per session, at most
 * `AGENT_MEMORY_RECALL_LIMIT`.
 */
export function selectAgentMemoryHandoff(input: {
  entries: readonly DeliverableAgentMemory[];
  prompt: string;
  promptAnchors: readonly Anchor[];
  delivered: Readonly<Record<string, string>>;
  characterLimit: number;
}): AgentMemorySelection {
  const tokens = new Set(
    input.prompt
      .split(/[\s`'"(),;!?]+/u)
      .map((token) => token.replace(/[.:]+$/u, ""))
      .filter((token) => token !== ""),
  );
  const chosen = input.entries
    .filter(
      (stored) =>
        input.delivered[stored.itemId] === undefined &&
        !heldAgainstCanon(stored.entry) &&
        !dormant(stored.entry),
    )
    .filter(
      (stored) =>
        tokens.has(stored.entry.subject) ||
        stored.entry.anchors.some((anchor) => anchorNamed(anchor, input.promptAnchors, tokens)),
    )
    .sort((left, right) => right.version - left.version)
    .slice(0, AGENT_MEMORY_RECALL_LIMIT);
  if (chosen.length === 0) return EMPTY;
  const lines: string[] = [];
  const loaded: AgentMemoryLoad[] = [];
  const omitted: AgentMemorySelection["omittedMemory"] = [];
  const deliveredText: Record<string, string> = {};
  let used = HANDOFF_HEADER.length;
  for (const stored of chosen) {
    const { entry } = stored;
    const line = `- ${entry.kind} ${entry.subject} (agent ${entry.agentId}, ${entry.source.origin} in ${entry.workspaceId ?? "no conversation"})`;
    if (used + 1 + line.length > input.characterLimit) {
      omitted.push({ itemId: stored.itemId, reason: "character_limit" });
      continue;
    }
    used += 1 + line.length;
    lines.push(line);
    loaded.push({ itemId: stored.itemId, form: "subject", anchors: "unknown" });
    // Marked as a subject line given: from now on the session reads the entry as handed over, and
    // its text arrives by scope or recall as for the agent's own.
    deliveredText[stored.itemId] = `subject:${stored.contentHash}`;
  }
  return {
    text: lines.length === 0 ? "" : [HANDOFF_HEADER, ...lines].join("\n"),
    selectedMemoryIds: chosen.map((stored) => stored.itemId),
    loadedMemory: loaded,
    omittedMemory: omitted,
    deliveredText,
  };
}
