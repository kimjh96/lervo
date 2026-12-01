// Agent memory through terminal hooks (ADR-0693 decision 3): reads the session agent's entries
// and their anchors' states, and lets core choose what a session start, an action, or a prompt
// carries. Only a session with an agent identity receives memory; the owner's terminal none.
import {
  openKnowledgeStoreStorage,
  openProjectStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import {
  findAnchors,
  selectAgentMemoryAtStart,
  selectAgentMemoryForAction,
  selectAgentMemoryRecall,
  sha256,
  type AgentMemoryAnchorView,
  type AgentMemoryEntry,
  type AgentMemoryWaitCheck,
  type AgentMemorySelection,
  type DeliverableAgentMemory,
  type KnowledgeDeliveryTrigger,
  type PlanLedger,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  agentMemoryAnchorStates,
  agentMemoryWritable,
  originGitHubRepository,
  readAgentMemory,
  readKnowledgeStore,
  readPlanLedger,
  recordKnowledgeDelivery,
} from "@lervo/repository-knowledge-runtime";

import { sessionWaitChecks } from "./commitment-wait-inputs.js";
import {
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";

export interface SessionMemory {
  entries: DeliverableAgentMemory[];
  states: Map<string, AgentMemoryAnchorView>;
  /** Session start's wait labels (ADR-0696), when they were read; absent, waits read unchecked. */
  checkWait?: (stored: { itemId: string; entry: AgentMemoryEntry }) => AgentMemoryWaitCheck;
}

/** The agent's current entries and their anchors' states, or null when none can be delivered. */
export async function readSessionMemory(input: {
  storage: KnowledgeStoreStorage;
  evidenceRoot: string;
  executionRoot: string;
  agentId: string | null;
  now: Date;
  /** Reads session start's wait labels too, with one anchor check over what the waits name. */
  checkWaits?: boolean;
}): Promise<SessionMemory | null> {
  if (input.agentId === null || !agentMemoryWritable(input.storage)) return null;
  const entries = (await readAgentMemory(input.storage, input.agentId)).entries;
  if (entries.length === 0) return null;
  const hasPlanAnchor = entries.some((stored) =>
    stored.entry.anchors.some((anchor) => anchor.kind === "plan_item"),
  );
  let ledger: PlanLedger | null = null;
  if (hasPlanAnchor) {
    const project = await openProjectStorage(input.evidenceRoot).catch(() => null);
    try {
      ledger = project === null ? null : readPlanLedger(project);
    } finally {
      await project?.close();
    }
  }
  const states = await agentMemoryAnchorStates({
    root: input.executionRoot,
    entries,
    readPlanLedger: () => ledger,
    now: input.now,
  });
  const checkWait =
    input.checkWaits === true
      ? await sessionWaitChecks({
          storage: input.storage,
          evidenceRoot: input.evidenceRoot,
          executionRoot: input.executionRoot,
          openProject: (root) => openProjectStorage(root),
          entries,
          now: input.now,
        }).catch(() => undefined)
      : undefined;
  return { entries, states, ...(checkWait === undefined ? {} : { checkWait }) };
}

/** What memory one call carries: subject lines at session start, text on a matching action. */
export function memoryForTrigger(
  memory: SessionMemory,
  trigger: KnowledgeDeliveryTrigger,
  input: {
    delivered: Readonly<Record<string, string>>;
    conversationId: string | null;
    characterLimit: number;
  },
): AgentMemorySelection | null {
  if (input.characterLimit <= 0) return null;
  if (trigger.kind === "session_start")
    return selectAgentMemoryAtStart({
      entries: memory.entries,
      states: memory.states,
      conversationId: input.conversationId,
      characterLimit: input.characterLimit,
      ...(memory.checkWait === undefined ? {} : { checkWait: memory.checkWait }),
    });
  if (trigger.kind === "prompt") return null;
  return selectAgentMemoryForAction({
    entries: memory.entries,
    states: memory.states,
    trigger,
    delivered: input.delivered,
    characterLimit: input.characterLimit,
  });
}

/** What a prompt recalls by structure: an anchor, a commit, a path, or a subject it names. */
export async function memoryForPrompt(
  memory: SessionMemory,
  input: {
    prompt: string;
    executionRoot: string;
    delivered: Readonly<Record<string, string>>;
    characterLimit: number;
  },
): Promise<AgentMemorySelection> {
  const repository = (await originGitHubRepository(input.executionRoot)) ?? "";
  return selectAgentMemoryRecall({
    entries: memory.entries,
    states: memory.states,
    prompt: input.prompt,
    promptAnchors: findAnchors(input.prompt, repository),
    delivered: input.delivered,
    characterLimit: input.characterLimit,
  });
}

/**
 * A prompt's recall for an agent session, on every prompt: entries whose anchors, commits, paths,
 * or subject the prompt names, once per session, recorded as a `prompt` delivery. Nothing for a
 * session without an agent identity, or a store that does not record memory yet.
 */
export async function deliverPromptMemory(input: {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  agentId: string | null;
  prompt: string;
  characterLimit: number;
  now: Date;
}): Promise<string | null> {
  if (input.agentId === null) return null;
  const storage = await openKnowledgeStoreStorage(input.evidenceRoot);
  try {
    const memory = await readSessionMemory({ ...input, storage });
    if (memory === null) return null;
    const session = await readTerminalKnowledgeSession(
      input.evidenceRoot,
      input.provider,
      input.providerSessionId,
    );
    const recalled = await memoryForPrompt(memory, {
      prompt: input.prompt,
      executionRoot: input.executionRoot,
      delivered: session.delivered,
      characterLimit: input.characterLimit,
    });
    if (recalled.selectedMemoryIds.length === 0) return null;
    await writeTerminalKnowledgeSession(
      input.evidenceRoot,
      input.provider,
      input.providerSessionId,
      {
        ...session,
        delivered: { ...session.delivered, ...recalled.deliveredText },
      },
    );
    recordKnowledgeDelivery(
      storage,
      {
        sessionDigest: sha256(input.providerSessionId),
        agentId: input.agentId,
        adapter: input.provider,
        turnDigest: sha256(`${input.providerSessionId}\0prompt-memory:${input.now.toISOString()}`),
        version: readKnowledgeStore(storage).version,
        trigger: "prompt",
        decision: "context",
        selectedRuleIds: [],
        loadedRuleIds: [],
        omittedRules: [],
        outputCharacters: recalled.text.length,
        memory: {
          selectedMemoryIds: recalled.selectedMemoryIds,
          loadedMemory: recalled.loadedMemory,
          omittedMemory: recalled.omittedMemory,
        },
      },
      input.now,
    );
    return recalled.text === "" ? null : recalled.text;
  } finally {
    await storage.close();
  }
}
