/**
 * The marks a memory line carries beside its subject (ADR-0693): whose lesson it is, whether
 * canon holds it back, what a commitment waits on and whether that was checked, and which of its
 * anchors moved. Pure text; delivery decides which lines go out.
 */
import {
  agentMemoryWaitRetired,
  type AgentMemoryEntry,
  type AgentMemoryWait,
  type AgentMemoryWaitCheck,
} from "./agent-memory-entry.js";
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
 * What a wait is on, as the `Stop` gate names it (ADR-0696): `waiting on ci_completed PR #886`,
 * or the awaited agent for `room_answered`; a retired wait says it is no longer watched.
 */
export function agentMemoryWaitLabel(wait: AgentMemoryWait): string {
  const on = wait.anchor !== null ? anchorLabel(wait.anchor) : (wait.fromAgentId ?? "");
  if (agentMemoryWaitRetired(wait)) return `waited on ${wait.event} ${on}, no longer watched`;
  return `waiting on ${wait.event} ${on}`;
}

/** Until event resume checks waits (ADR-0696 part 2), session start names every wait unchecked. */
export const noAgentMemoryWaitCheck = (): AgentMemoryWaitCheck => ({
  unchecked: "no event check yet",
});

function waitNote(entry: AgentMemoryEntry, check: AgentMemoryWaitCheck | null): string {
  const wait = entry.waitsOn ?? null;
  if (wait === null) return "";
  if (agentMemoryWaitRetired(wait)) return ` (${agentMemoryWaitLabel(wait)})`;
  if (check === null) return "";
  const on = wait.anchor !== null ? anchorLabel(wait.anchor) : (wait.fromAgentId ?? "");
  if ("unchecked" in check)
    return ` (waiting on ${wait.event} ${on}, unchecked: ${check.unchecked})`;
  return check.happened ? ` (${wait.event} ${on} happened)` : ` (waiting on ${wait.event} ${on})`;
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

/** What a line says beside its subject: whose lesson, held, its wait, and stale anchors. */
export function agentMemoryMark(
  entry: AgentMemoryEntry,
  states: ReadonlyMap<string, AgentMemoryAnchorView>,
  check: AgentMemoryWaitCheck | null,
) {
  const notes = staleNotes(entry, states);
  return `${levelNote(entry)}${heldNote(entry)}${waitNote(entry, check)}${notes.length === 0 ? "" : ` (stale: ${notes.join("; ")})`}`;
}
