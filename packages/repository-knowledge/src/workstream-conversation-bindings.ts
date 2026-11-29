import { RepositoryKnowledgeError } from "./types.js";
import {
  readWorkstreamSelectionFile,
  writeWorkstreamSelectionFile,
} from "./workstream-selection-file.js";

/**
 * Local selection only: which workstream each conversation worktree continues, whatever branch it
 * has checked out. Never canonical. A separate file from the branch bindings, whose branch-name
 * check would reject a conversation key and make an older CLI refuse the whole file.
 */
export const WORKSTREAM_CONVERSATION_BINDINGS_PATH =
  ".lervo/state/workstreams/conversation-bindings.json";
const MAXIMUM_CONVERSATION_BINDINGS = 256;
const WORKSTREAM_ID = /^wks_[a-f0-9]{24}$/u;
const CONVERSATION_ID = /^wsp_[a-f0-9]{24}$/u;

export interface WorkstreamConversationBinding {
  conversationId: string;
  workstreamId: string;
}

export interface WorkstreamConversationBindings {
  schemaVersion: 1;
  /** Oldest binding first; recording a binding moves it to the end. */
  bindings: WorkstreamConversationBinding[];
}

function validBindings(value: unknown): value is WorkstreamConversationBindings {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<WorkstreamConversationBindings>;
  if (candidate.schemaVersion !== 1 || !Array.isArray(candidate.bindings)) return false;
  const conversations = new Set<string>();
  return (
    candidate.bindings.length <= MAXIMUM_CONVERSATION_BINDINGS &&
    candidate.bindings.every((binding: unknown) => {
      if (typeof binding !== "object" || binding === null) return false;
      const { conversationId, workstreamId, ...rest } = binding as Record<string, unknown>;
      if (
        Object.keys(rest).length > 0 ||
        typeof conversationId !== "string" ||
        !CONVERSATION_ID.test(conversationId) ||
        conversations.has(conversationId) ||
        typeof workstreamId !== "string" ||
        !WORKSTREAM_ID.test(workstreamId)
      )
        return false;
      conversations.add(conversationId);
      return true;
    })
  );
}

export async function readWorkstreamConversationBindings(
  repositoryRoot: string,
): Promise<WorkstreamConversationBindings | null> {
  const content = await readWorkstreamSelectionFile(
    repositoryRoot,
    WORKSTREAM_CONVERSATION_BINDINGS_PATH,
    "workstream conversation bindings",
  );
  if (content === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    value = null;
  }
  if (!validBindings(value))
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "The workstream conversation bindings do not satisfy the v1 contract.",
    );
  return value;
}

/** The workstream a conversation continues, or undefined. */
export function conversationWorkstream(
  bindings: WorkstreamConversationBindings | null,
  conversationId: string,
): string | undefined {
  return bindings?.bindings.find((binding) => binding.conversationId === conversationId)
    ?.workstreamId;
}

/**
 * The bindings with the conversation bound to the workstream as the newest entry. Past the bound,
 * the oldest bindings are dropped: a conversation that long idle re-binds from its branch.
 */
export function withConversationBinding(
  bindings: WorkstreamConversationBindings | null,
  binding: WorkstreamConversationBinding,
): WorkstreamConversationBindings {
  const others = (bindings?.bindings ?? []).filter(
    (entry) => entry.conversationId !== binding.conversationId,
  );
  const ordered = [...others, { ...binding }];
  return {
    schemaVersion: 1,
    bindings: ordered.slice(Math.max(0, ordered.length - MAXIMUM_CONVERSATION_BINDINGS)),
  };
}

export async function writeWorkstreamConversationBindings(
  repositoryRoot: string,
  value: WorkstreamConversationBindings,
): Promise<void> {
  if (!validBindings(value))
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "The workstream conversation bindings do not satisfy the v1 contract.",
    );
  await writeWorkstreamSelectionFile(
    repositoryRoot,
    WORKSTREAM_CONVERSATION_BINDINGS_PATH,
    `${JSON.stringify({ schemaVersion: 1, bindings: value.bindings })}\n`,
  );
}
