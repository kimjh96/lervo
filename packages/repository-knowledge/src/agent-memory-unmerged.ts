/**
 * Two sessions that write one subject from the same base both keep their text (ADR-0726 decision
 * 5). The store's writer decides each `agent_memory` write on its base; a text write whose base
 * moved is kept in one version with every current text beside it, marked unmerged, and the agent's
 * next `lervo agent memory record` based on that version merges them. A lesson written at the end
 * of other work replaces only its own session's text, so the texts kept beside stay. Nothing here calls an AI.
 */
import {
  AGENT_MEMORY_LIST_LIMIT,
  type AgentMemoryEntry,
  type AgentMemoryUnmergedText,
} from "./agent-memory-entry.js";
import { agentMemoryOutdatedNote } from "./agent-memory-marks.js";
import { agentMemoryWrittenAt } from "./agent-memory-rewrite.js";
import { canonicalJson } from "./integrity.js";

function asUnmerged(entry: AgentMemoryEntry): AgentMemoryUnmergedText {
  return {
    text: entry.text,
    kind: entry.kind,
    sessionDigest: entry.source.sessionDigest,
    recordedAt: agentMemoryWrittenAt(entry),
    ...((entry.outdatedParts ?? null) === null ? {} : { outdatedParts: entry.outdatedParts! }),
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

/** Each text once, in order, without `own` and up to the entry's list bound. */
function byText(texts: readonly AgentMemoryUnmergedText[], own: string): AgentMemoryUnmergedText[] {
  const seen = new Set([own]);
  return texts
    .filter(({ text }) => {
      if (seen.has(text)) return false;
      seen.add(text);
      return true;
    })
    .slice(0, AGENT_MEMORY_LIST_LIMIT);
}

/**
 * `written`, a write of its own text alone over `base`, such as a lesson at `lervo work done
 * --learned`. A base with one text is replaced, as the lesson the agent was shown. A base that
 * keeps texts beside its own holds texts of several sessions: the write replaces only the texts of
 * its own session, by `source.sessionDigest`, and every other text stays beside it, the base's own
 * text included when another session wrote it. A writer whose session wrote none of them, such as
 * a third session or one recorded under the earlier digest form, replaces none. A version is merged
 * only by a write that asks for it, which the unmerged lines name. Until #1243's real run
 * (2026-12-06), a lesson replaced the whole version and lost every text kept beside it.
 */
export function carryUnmerged(
  written: AgentMemoryEntry,
  base: AgentMemoryEntry | null,
): AgentMemoryEntry {
  const { unmerged: _unmerged, ...own } = written;
  const beside = base?.unmerged ?? [];
  if (base === null || beside.length === 0) return own;
  const writer = written.source.sessionDigest;
  const others = [asUnmerged(base), ...beside].filter(
    ({ sessionDigest }) => writer === null || sessionDigest !== writer,
  );
  const carried = byText(others, written.text);
  return carried.length === 0 ? own : { ...own, unmerged: carried };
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
 * not see: its own first, then each text it carries that `current` still keeps, then each current
 * text that was not in `base`, once. A text already kept leaves the version as it is. The paths and
 * evidence of both stay with it.
 */
export function keepBesideCurrent(
  current: AgentMemoryEntry,
  written: AgentMemoryEntry,
  base: AgentMemoryEntry | null,
): AgentMemoryEntry {
  if (!agentMemoryKeptBeside(current)) return written;
  // Exact files stay only beside the folders they stand for: joined with another scope, the paths of
  // that one would no longer deliver the version they share.
  const scope = {
    paths: union(written.scope.paths, current.scope.paths),
    actions: union(written.scope.actions, current.scope.actions),
  };
  const evidence = union(written.source.evidence, current.source.evidence);
  // One text that does not rest on its paths keeps the version they share from resting on them.
  const pathsFrom = written.pathsFrom ?? current.pathsFrom;
  const origin = pathsFrom === undefined ? {} : { pathsFrom };
  const others = [asUnmerged(current), ...(current.unmerged ?? [])];
  // The same text from another session is already kept: the version stays as it is.
  if (others.some((other) => other.text === written.text))
    return { ...current, scope, ...origin, source: { ...current.source, evidence } };
  const seen = new Set(
    base === null ? [] : [base.text, ...(base.unmerged ?? []).map(({ text }) => text)],
  );
  const kept = others.filter(
    (other, index) =>
      !seen.has(other.text) && others.findIndex((earlier) => earlier.text === other.text) === index,
  );
  // A text the write carries from its base and `current` no longer keeps was merged meanwhile.
  const still = new Set(others.map(({ text }) => text));
  const carried = (written.unmerged ?? []).filter(({ text }) => still.has(text));
  const unmerged = byText([...carried, ...kept], written.text);
  const { unmerged: _unmerged, ...own } = written;
  return {
    ...own,
    scope,
    ...origin,
    source: { ...written.source, evidence },
    ...(unmerged.length === 0 ? {} : { unmerged }),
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
      (other) =>
        `  - also written ${other.recordedAt} (${other.kind})${agentMemoryOutdatedNote(other)}: ${other.text}`,
    ),
    `  These texts were written from the same base by different sessions; write them as one with \`lervo agent memory record --subject ${entry.subject}\`.`,
  ];
}
