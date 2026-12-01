/**
 * What of an agent's memory reaches its session, and when (ADR-0693 decision 3): subject lines at
 * session start, ordered by relevance, within a share of the start budget; an entry's text with
 * the read or action its scope matches, or when the prompt names its subject or one of its
 * anchors, once per session. Every line says it is non-canonical, and an entry whose anchor moved
 * arrives marked stale with the current state beside it. Pure: callers read the store and the
 * anchors' states.
 */
import {
  agentMemoryCommitmentState,
  type AgentMemoryEntry,
  type AgentMemoryWait,
  type AgentMemoryWaitCheck,
} from "./agent-memory-entry.js";
import { anchorKey, type Anchor } from "./anchor-check.js";
import { knowledgeGlobMatch, type KnowledgeDeliveryTrigger } from "./knowledge-delivery-scope.js";

/** An anchor's state as delivery shows it; `unknown` when no check finished. */
export interface AgentMemoryAnchorView {
  state: "current" | "stale" | "unknown";
  /** The current state beside a stale anchor, such as `merged`, or a new head. */
  note: string | null;
}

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

/** At session start, memory takes at most this many characters: five lines' worth. */
export const AGENT_MEMORY_START_SHARE = 500;
/** At most this many entries come back on one prompt. */
export const AGENT_MEMORY_RECALL_LIMIT = 3;
const START_HEADER =
  "Your memory (non-canonical, your own earlier work; read one with `lervo agent memory show <subject>`):";
const TEXT_HEADER = "From your memory (non-canonical; check it against the current state):";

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

function staleNotes(entry: AgentMemoryEntry, states: ReadonlyMap<string, AgentMemoryAnchorView>) {
  return entry.anchors.flatMap((anchor) => {
    const view = states.get(anchorKey(anchor));
    return view?.state === "stale" ? [`${anchorLabel(anchor)} ${view.note ?? "moved"}`] : [];
  });
}

export function anchorLabel(anchor: Anchor): string {
  switch (anchor.kind) {
    case "pull_request":
      return `PR #${anchor.number}`;
    case "plan_item":
      return anchor.itemId.slice(0, 12);
    case "tag":
      return anchor.name;
    case "file":
      return anchor.path;
  }
}

/** Until event resume checks waits (ADR-0696 part 2), session start names every wait unchecked. */
const NO_WAIT_CHECK = (): AgentMemoryWaitCheck => ({ unchecked: "no event check yet" });

function waitNote(entry: AgentMemoryEntry, check: AgentMemoryWaitCheck | null): string {
  const wait = entry.waitsOn ?? null;
  if (wait === null || check === null) return "";
  const on = wait.anchor !== null ? anchorLabel(wait.anchor) : (wait.fromAgentId ?? "");
  if ("unchecked" in check)
    return ` (waiting on ${wait.event} ${on}, unchecked: ${check.unchecked})`;
  return check.happened ? ` (${wait.event} ${on} happened)` : ` (waiting on ${wait.event} ${on})`;
}

/** Whether evidence put the entry to rest (ADR-0693 decision 5); it is never delivered. */
function dormant(entry: AgentMemoryEntry): boolean {
  return (entry.dormant ?? null) !== null;
}

/** Whether an owner rule decides differently, so the entry is held back (ADR-0693). */
function held(entry: AgentMemoryEntry): boolean {
  return (entry.heldAgainstCanon ?? null) !== null;
}

function heldNote(entry: AgentMemoryEntry): string {
  const ruleIds = entry.heldAgainstCanon?.ruleIds ?? [];
  return held(entry)
    ? ` (held: owner rule ${ruleIds.map((id) => id.slice(0, 13)).join(", ")} decides differently; supersede it)`
    : "";
}

function mark(
  entry: AgentMemoryEntry,
  states: ReadonlyMap<string, AgentMemoryAnchorView>,
  check: AgentMemoryWaitCheck | null,
) {
  const notes = staleNotes(entry, states);
  return `${heldNote(entry)}${waitNote(entry, check)}${notes.length === 0 ? "" : ` (stale: ${notes.join("; ")})`}`;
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
  /** Checks what a commitment waits on; absent, every wait is named unchecked. */
  checkWait?: (wait: AgentMemoryWait) => AgentMemoryWaitCheck;
}): AgentMemorySelection {
  const awake = input.entries.filter((stored) => !dormant(stored.entry));
  if (awake.length === 0) return EMPTY;
  const checkWait = input.checkWait ?? NO_WAIT_CHECK;
  const checks = new Map<string, AgentMemoryWaitCheck | null>();
  for (const stored of awake) {
    const wait = stored.entry.kind === "commitment" ? (stored.entry.waitsOn ?? null) : null;
    checks.set(stored.itemId, wait === null ? null : checkWait(wait));
  }
  // An actionable commitment first, a waiting one next (ADR-0696), then this conversation's.
  // An entry canon holds back comes first, so its agent supersedes it.
  const rank = (stored: DeliverableAgentMemory) =>
    held(stored.entry)
      ? -1
      : stored.entry.kind === "commitment"
        ? agentMemoryCommitmentState(stored.entry, () => checks.get(stored.itemId)!) ===
          "actionable"
          ? 0
          : 1
        : input.conversationId !== null && stored.entry.workspaceId === input.conversationId
          ? 2
          : 3;
  const ordered = [...awake].sort(
    (left, right) => rank(left) - rank(right) || right.version - left.version,
  );
  const limit = Math.min(input.share ?? AGENT_MEMORY_START_SHARE, input.characterLimit);
  const lines: string[] = [];
  const loaded: AgentMemoryLoad[] = [];
  const omitted: AgentMemorySelection["omittedMemory"] = [];
  let used = START_HEADER.length;
  for (const stored of ordered) {
    const line = `- ${stored.entry.kind} ${stored.entry.subject}${canonNote(stored)}${mark(stored.entry, input.states, checks.get(stored.itemId) ?? null)}`;
    if (used + 1 + line.length > limit) {
      omitted.push({ itemId: stored.itemId, reason: "character_limit" });
      continue;
    }
    used += 1 + line.length;
    lines.push(line);
    loaded.push({
      itemId: stored.itemId,
      form: "subject",
      anchors: agentMemoryAnchorView(stored.entry, input.states),
    });
  }
  return {
    text: lines.length === 0 ? "" : [START_HEADER, ...lines].join("\n"),
    selectedMemoryIds: ordered.map((stored) => stored.itemId),
    loadedMemory: loaded,
    omittedMemory: omitted,
    deliveredText: {},
  };
}

/** Whether `entry`'s scope selects it for `trigger`; an unscoped entry never rides on an action. */
function scopeMatches(entry: AgentMemoryEntry, trigger: KnowledgeDeliveryTrigger): boolean {
  if (trigger.kind === "action") return entry.scope.actions.includes(trigger.action);
  if (trigger.kind !== "read" && trigger.kind !== "write") return false;
  if (trigger.kind === "write" && entry.scope.actions.includes("edit")) return true;
  return entry.scope.paths.some((glob) =>
    trigger.paths.some((path) => knowledgeGlobMatch(glob, path) !== null),
  );
}

/** Whether a handoff gave the session this entry's subject line, so it is another agent's. */
function handedOver(stored: DeliverableAgentMemory, delivered: Readonly<Record<string, string>>) {
  return delivered[stored.itemId]?.startsWith("subject:") === true;
}

function textSelection(
  chosen: readonly DeliverableAgentMemory[],
  states: ReadonlyMap<string, AgentMemoryAnchorView>,
  characterLimit: number,
  delivered: Readonly<Record<string, string>>,
): AgentMemorySelection {
  if (chosen.length === 0) return EMPTY;
  const blocks: string[] = [];
  const loaded: AgentMemoryLoad[] = [];
  const omitted: AgentMemorySelection["omittedMemory"] = [];
  const deliveredText: Record<string, string> = {};
  let used = TEXT_HEADER.length;
  for (const stored of chosen) {
    // Canon wins over memory: a held entry's text reaches no one.
    if (held(stored.entry)) {
      omitted.push({ itemId: stored.itemId, reason: "against_canon" });
      continue;
    }
    // A handed-over entry's text arrives as for the agent's own (ADR-0693), saying whose it is.
    const whose = handedOver(stored, delivered) ? ` (handed over: ${stored.entry.agentId}'s)` : "";
    const block = `- ${stored.entry.kind} ${stored.entry.subject}${whose}${canonNote(stored)}${mark(stored.entry, states, (stored.entry.waitsOn ?? null) === null ? null : NO_WAIT_CHECK())}: ${stored.entry.text}`;
    if (used + 1 + block.length > characterLimit) {
      omitted.push({ itemId: stored.itemId, reason: "character_limit" });
      continue;
    }
    used += 1 + block.length;
    blocks.push(block);
    loaded.push({
      itemId: stored.itemId,
      form: "text",
      anchors: agentMemoryAnchorView(stored.entry, states),
    });
    deliveredText[stored.itemId] = stored.contentHash;
  }
  return {
    text: blocks.length === 0 ? "" : [TEXT_HEADER, ...blocks].join("\n"),
    selectedMemoryIds: chosen.map((stored) => stored.itemId),
    loadedMemory: loaded,
    omittedMemory: omitted,
    deliveredText,
  };
}

/** Before a read or action: the text of entries whose scope matches, once per session. */
export function selectAgentMemoryForAction(input: {
  entries: readonly DeliverableAgentMemory[];
  states: ReadonlyMap<string, AgentMemoryAnchorView>;
  trigger: KnowledgeDeliveryTrigger;
  delivered: Readonly<Record<string, string>>;
  characterLimit: number;
}): AgentMemorySelection {
  const chosen = input.entries.filter(
    (stored) =>
      !dormant(stored.entry) &&
      input.delivered[stored.itemId] !== stored.contentHash &&
      scopeMatches(stored.entry, input.trigger),
  );
  return textSelection(chosen, input.states, input.characterLimit, input.delivered);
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
  return textSelection(chosen, input.states, input.characterLimit, input.delivered);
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
        !held(stored.entry) &&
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
