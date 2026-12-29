/**
 * The marks a memory line carries beside its subject (ADR-0693): whose lesson it is, whether
 * canon holds it back, what a commitment waits on and whether that was checked, and which of its
 * anchors moved. Pure text; delivery decides which lines go out.
 */
import type { AgentMemoryEntry } from "./agent-memory-entry.js";
import { agentMemoryWaitRetired, type AgentMemoryWait } from "./agent-memory-wait.js";
import { anchorKey, type Anchor } from "./anchor-check.js";

/** An anchor's state as delivery shows it; `unknown` when no check finished. */
export interface AgentMemoryAnchorView {
  state: "current" | "stale" | "unknown";
  /** The current state beside a stale anchor, such as `merged`, or a new head. */
  note: string | null;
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

/**
 * What a commitment waits on, as a memory line names it: the awaited agent, or for a wait stored
 * before ADR-0700, what it was on and that Lervo no longer watches it.
 */
export function agentMemoryWaitLabel(wait: AgentMemoryWait): string {
  const on = wait.anchor !== null ? anchorLabel(wait.anchor) : (wait.fromAgentId ?? "");
  if (agentMemoryWaitRetired(wait)) return `waited on ${wait.event} ${on}, no longer watched`;
  return `waiting on ${wait.event} ${on}`;
}

function waitNote(entry: AgentMemoryEntry): string {
  const wait = entry.waitsOn ?? null;
  return wait === null ? "" : ` (${agentMemoryWaitLabel(wait)})`;
}

/** Whether an owner rule decides differently, so the entry is held back (ADR-0693). */
export function heldAgainstCanon(entry: AgentMemoryEntry): boolean {
  return (entry.heldAgainstCanon ?? null) !== null;
}

function heldNote(entry: AgentMemoryEntry): string {
  const ruleIds = entry.heldAgainstCanon?.ruleIds ?? [];
  return heldAgainstCanon(entry)
    ? ` (held: owner rule ${ruleIds.map((id) => id.slice(0, 13)).join(", ")} decides differently; supersede it)`
    : "";
}

/** A risen lesson says whose it is: the role's or the whole team's (ADR-0693 decision 8). */
function levelNote(entry: AgentMemoryEntry): string {
  if (entry.level === "role") return ` (lesson of every ${entry.rise?.role ?? "role"} agent)`;
  return entry.level === "repository" ? " (lesson of the whole team)" : "";
}

/** Which of the entry's words are no longer so, and what shows it (ADR-1087). */
export function agentMemoryOutdatedNote({
  outdatedParts,
}: Pick<AgentMemoryEntry, "outdatedParts">): string {
  const parts = (outdatedParts ?? []).map(({ words, shown }) => `as ${shown.in} shows: "${words}"`);
  return parts.length === 0 ? "" : ` (no longer so, ${parts.join("; ")})`;
}

/** What a line says beside its subject: whose lesson, held, its wait, and what is out of date. */
export function agentMemoryMark(
  entry: AgentMemoryEntry,
  states: ReadonlyMap<string, AgentMemoryAnchorView>,
) {
  const notes = staleNotes(entry, states);
  return `${levelNote(entry)}${heldNote(entry)}${waitNote(entry)}${agentMemoryOutdatedNote(entry)}${notes.length === 0 ? "" : ` (stale: ${notes.join("; ")})`}`;
}
