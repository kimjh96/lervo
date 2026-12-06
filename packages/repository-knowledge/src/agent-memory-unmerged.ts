/**
 * Two sessions that write one subject from the same base both keep their text (ADR-0726 decision
 * 5). The store's writer decides each `agent_memory` write on its base; a text write whose base
 * moved is kept in one version with every current text beside it, marked unmerged, and the agent's
 * next write based on that version merges them. Nothing here calls an AI.
 */
import {
  AGENT_MEMORY_LIST_LIMIT,
  type AgentMemoryEntry,
  type AgentMemoryUnmergedText,
} from "./agent-memory-entry.js";
import { canonicalJson } from "./integrity.js";

function asUnmerged(entry: AgentMemoryEntry): AgentMemoryUnmergedText {
  return {
    text: entry.text,
    kind: entry.kind,
    sessionDigest: entry.source.sessionDigest,
    recordedAt: entry.recordedAt,
  };
}

/** Each value once, in order, up to the entry's list bound. */
function union<T>(first: readonly T[], second: readonly T[]): T[] {
  const seen = new Set<string>();
  return [...first, ...second]
    .filter((value) => {
      const key = canonicalJson(value);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, AGENT_MEMORY_LIST_LIMIT);
}

/**
 * Whether `current` holds texts its agent still receives, which a write whose base moved keeps
 * beside its own. A dormant or held entry is not delivered, and a commitment ends by what is
 * written over it, so a write replaces each of them, and the earlier text stays in history.
 */
export function agentMemoryKeptBeside(current: AgentMemoryEntry): boolean {
  return (
    (current.dormant ?? null) === null &&
    (current.heldAgainstCanon ?? null) === null &&
    current.kind !== "commitment"
  );
}

/**
 * `written`, whose base moved past `current`, as one version that keeps every text its writer did
 * not see: its own first, then each current text that was not in `base`, once. A text already
 * kept leaves the version as it is. The paths and evidence of both stay with it.
 */
export function keepBesideCurrent(
  current: AgentMemoryEntry,
  written: AgentMemoryEntry,
  base: AgentMemoryEntry | null,
): AgentMemoryEntry {
  if (!agentMemoryKeptBeside(current)) return written;
  const scope = {
    paths: union(written.scope.paths, current.scope.paths),
    actions: union(written.scope.actions, current.scope.actions),
  };
  const evidence = union(written.source.evidence, current.source.evidence);
  const others = [asUnmerged(current), ...(current.unmerged ?? [])];
  // The same text from another session is already kept: the version stays as it is.
  if (others.some((other) => other.text === written.text))
    return { ...current, scope, source: { ...current.source, evidence } };
  const seen = new Set(
    base === null ? [] : [base.text, ...(base.unmerged ?? []).map(({ text }) => text)],
  );
  const kept = others.filter(
    (other, index) =>
      !seen.has(other.text) && others.findIndex((earlier) => earlier.text === other.text) === index,
  );
  const { unmerged: _unmerged, ...own } = written;
  return {
    ...own,
    scope,
    source: { ...written.source, evidence },
    ...(kept.length === 0 ? {} : { unmerged: kept }),
  };
}

/**
 * The lines an unmerged entry is delivered with after its own text: each text kept beside it, and
 * a line asking its agent to write them as one. None for an entry with one text.
 */
export function agentMemoryUnmergedLines(entry: AgentMemoryEntry): string[] {
  const unmerged = entry.unmerged ?? [];
  if (unmerged.length === 0) return [];
  return [
    ...unmerged.map(
      (other) => `  - also written ${other.recordedAt} (${other.kind}): ${other.text}`,
    ),
    `  These texts were written from the same base by different sessions; write them as one with \`lervo agent memory record --subject ${entry.subject}\`.`,
  ];
}
