// What a session saw of its agent's memory, the base of its next write (ADR-0726 decision 5). A
// hook delivers texts and a command may show them; either counts, and a write whose base is not
// the item's current version keeps both texts instead of replacing one the session did not see.
import {
  agentMemoryOutdatedNote,
  type AgentMemoryUnmergedText,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import {
  readTerminalKnowledgeSession,
  subagentKnowledgeKeys,
  writeTerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";

/** Items a session keeps as shown; the oldest is forgotten first, and its next write keeps both. */
const SHOWN_ITEMS = 64;

export interface MemorySession {
  readonly provider: TerminalIntegrationProvider;
  readonly providerSessionId: string;
}

/** Per item, the content hashes the session saw. */
export interface SeenMemory {
  /** Shown by a command, which knows its session and not which of its contexts ran it. */
  readonly shown: Readonly<Record<string, string>>;
  /** Delivered by a hook: one set for the session's own context, then one for each subagent. */
  readonly delivered: readonly Readonly<Record<string, string>>[];
}

export const NOTHING_SEEN: SeenMemory = { shown: {}, delivered: [] };

/**
 * What any context of the session saw. A command cannot tell which of them runs it (ADR-0941), so
 * a text one of them was given is one the session saw.
 */
export async function readSeenMemory(root: string, session: MemorySession): Promise<SeenMemory> {
  const { provider, providerSessionId } = session;
  const subagents = await subagentKnowledgeKeys(root, provider, providerSessionId);
  const [own, ...others] = await Promise.all([
    readTerminalKnowledgeSession(root, provider, providerSessionId),
    ...subagents.map((key) => readTerminalKnowledgeSession(root, provider, providerSessionId, key)),
  ]);
  return {
    shown: own.memoryShown ?? {},
    delivered: [own, ...others].map((state) => state.delivered),
  };
}

/**
 * The base of a write on `itemId`: its current version when the session saw that one, else a
 * version it saw, else null, which reads as "the session saw none".
 */
export function writeBase(seen: SeenMemory, itemId: string, current: string | null): string | null {
  const versions = [seen.shown[itemId], ...seen.delivered.map((context) => context[itemId])].filter(
    // A handed-over subject line is delivered as `subject:…`, never a version of the text.
    (hash): hash is string => hash?.startsWith("sha256:") === true,
  );
  return current !== null && versions.includes(current) ? current : (versions[0] ?? null);
}

/** Records that the session was just shown the item's version in full. */
export async function markMemoryShown(
  root: string,
  session: MemorySession,
  itemId: string,
  contentHash: string,
  now: Date,
): Promise<void> {
  const state = await readTerminalKnowledgeSession(
    root,
    session.provider,
    session.providerSessionId,
  );
  const { [itemId]: _earlier, ...others } = state.memoryShown ?? {};
  const shown = Object.entries(others).slice(-(SHOWN_ITEMS - 1));
  await writeTerminalKnowledgeSession(
    root,
    session.provider,
    session.providerSessionId,
    { ...state, memoryShown: Object.fromEntries([...shown, [itemId, contentHash]]) },
    now,
  );
}

/** The lines that show the agent every text of a subject written from the same base. */
export function unmergedLines(input: {
  readonly subject: string;
  readonly kind: string;
  readonly text: string;
  readonly unmerged: readonly AgentMemoryUnmergedText[];
}): string[] {
  if (input.unmerged.length === 0) return [];
  return [
    `"${input.subject}" holds ${input.unmerged.length + 1} texts that different sessions wrote from the same base; all are kept and delivered until you write them as one:`,
    `- yours: ${input.text}`,
    ...input.unmerged.map(
      (other) =>
        `- written ${other.recordedAt} (${other.kind})${agentMemoryOutdatedNote(other)}: ${other.text}`,
    ),
    `Write them as one with \`lervo agent memory record --kind ${input.kind} --subject "${input.subject}" --stdin\`.`,
  ];
}
