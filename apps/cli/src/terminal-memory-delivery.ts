// Agent memory through terminal hooks (ADR-0693 decision 3): reads the session agent's entries
// and their anchors' states, and lets core choose what a session start, an action, or a prompt
// carries. Only a session with an agent identity receives memory; the owner's terminal none.
import { lstat } from "node:fs/promises";

import { openProjectStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import { readAgentRoleId } from "@lervo/agent-workforce";
import {
  agentMemoryReaches,
  agentMemorySelectedBy,
  findAnchors,
  selectAgentMemoryAtStart,
  selectAgentMemoryForAction,
  selectAgentMemoryHandoff,
  selectAgentMemoryRecall,
  sha256,
  type AgentMemoryAnchorView,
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
  agentMemoryCanonUnchecked,
  readAgentMemory,
  readKnowledgeRuleSetDigest,
  readKnowledgeStore,
  readPlanLedgerWithin,
  recordKnowledgeDelivery,
} from "@lervo/repository-knowledge-runtime";

import { leaveForObservation } from "./terminal-knowledge-observation-wait.js";
import {
  readTerminalKnowledgeSession,
  type HoldDeliveredMark,
  writeTerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import { openHookKnowledgeStore } from "./terminal-kept-knowledge-stores.js";

export interface SessionMemory {
  /** The entries that reach the agent, then those a handoff gave this session. */
  entries: DeliverableAgentMemory[];
  states: Map<string, AgentMemoryAnchorView>;
  /** Item IDs a handoff gave this session; session start leaves them out. */
  handed: ReadonlySet<string>;
  /** The files the session's work touches, which rank lessons at session start (ADR-0726). */
  workPaths?: readonly string[];
}

/**
 * The agent's current entries, with every other agent's entry a handoff gave this session (its
 * `subject:` mark in `delivered`), and their anchors' states; null when none can be delivered.
 */
export async function readSessionMemory(input: {
  storage: KnowledgeStoreStorage;
  evidenceRoot: string;
  executionRoot: string;
  agentId: string | null;
  delivered?: Readonly<Record<string, string>>;
  /** What the session's earlier contexts were given. */
  givenBefore?: Readonly<Record<string, string>> | undefined;
  /**
   * What the calls can select memory by. Only the entries one of them selects are then read
   * further: the agent's role, the plan ledger, and the check against canon are read for those
   * alone, and not at all when there are none. Absent, every entry that reaches the agent is read,
   * as a session start and a prompt need.
   */
  triggers?: readonly KnowledgeDeliveryTrigger[];
  /**
   * The files the session's work touches, read only for a session start, which alone ranks by
   * them (Bora, #1241): a read or action hook runs no Git for them.
   */
  workPaths?: (executionRoot: string) => Promise<readonly string[]>;
  /**
   * The hook's deadline on the performance clock. The plan ledger is read in pages that yield to
   * it, and a plan anchor is unknown when the ledger was not read to the end by then (ADR-0836).
   */
  deadlineMs: number;
  now: Date;
}): Promise<SessionMemory | null> {
  if (input.agentId === null || !agentMemoryWritable(input.storage)) return null;
  const agentId = input.agentId;
  const { delivered = {}, givenBefore = {}, triggers } = input;
  const given = { delivered, before: givenBefore };
  // And every other agent's entry a handoff gave this session.
  const handed = new Set(
    Object.entries(delivered)
      .filter(([, hash]) => hash.startsWith("subject:"))
      .map(([itemId]) => itemId),
  );
  // The store keeps every agent's entries. What can reach this agent is told by identity alone, so it
  // is settled before the calls' paths are matched, which costs a glob match per path and entry. A
  // role's lesson stays until the agent's role is read, below.
  const reachable = (await readAgentMemory(input.storage, null)).entries.filter(
    (each) =>
      each.entry.level === "role" ||
      agentMemoryReaches(each.entry, agentId, null) ||
      handed.has(each.itemId),
  );
  const candidates =
    triggers === undefined
      ? reachable
      : reachable.filter((each) =>
          triggers.some((trigger) => agentMemorySelectedBy(each, trigger, given)),
        );
  // ADR-0693 decision 8: an agent also receives the lessons its role and the repository hold. Only
  // a role's lesson needs the agent's role to tell whether it reaches the agent.
  const role = candidates.some((each) => each.entry.level === "role")
    ? await readAgentRoleId(input.evidenceRoot, agentId, { readOnly: true }).catch(() => null)
    : null;
  const entries = candidates.filter(
    (each) => agentMemoryReaches(each.entry, agentId, role) || handed.has(each.itemId),
  );
  if (entries.length === 0) return null;
  const hasPlanAnchor = entries.some((stored) =>
    stored.entry.anchors.some((anchor) => anchor.kind === "plan_item"),
  );
  let ledger: PlanLedger | null = null;
  if (hasPlanAnchor) {
    const project = await openProjectStorage(input.evidenceRoot).catch(() => null);
    try {
      ledger = project === null ? null : await readPlanLedgerWithin(project, input.deadlineMs);
    } finally {
      await project?.close();
    }
  }
  // An entry the check against canon has not settled is delivered marked so (ADR-0693). The check
  // compares the rule set's digest alone, which reads no rule bodies (pli_34cf6939).
  const ruleSetDigest = await readKnowledgeRuleSetDigest(input.storage, input.evidenceRoot).catch(
    () => null,
  );
  const unchecked =
    ruleSetDigest === null
      ? null
      : await agentMemoryCanonUnchecked(input.evidenceRoot, entries, ruleSetDigest);
  const marked: DeliverableAgentMemory[] = entries.map((stored) => {
    const why = unchecked === null ? "rules_unreadable" : unchecked.get(stored.itemId);
    return why === undefined ? stored : { ...stored, canonUnchecked: why };
  });
  const states = await agentMemoryAnchorStates({
    root: input.executionRoot,
    entries: marked,
    readPlanLedger: () => ledger,
    now: input.now,
  });
  return {
    entries: marked,
    states,
    handed,
    ...(input.workPaths === undefined
      ? {}
      : { workPaths: await input.workPaths(input.executionRoot) }),
  };
}

/** What memory one call carries: text at session start and on a matching action (ADR-0726). */
export function memoryForTrigger(
  memory: SessionMemory,
  trigger: KnowledgeDeliveryTrigger,
  input: {
    delivered: Readonly<Record<string, string>>;
    givenBefore: Readonly<Record<string, string>> | undefined;
    conversationId: string | null;
    characterLimit: number;
    /** What the text may reach with a lesson for a folder above the call's files. */
    aboveCharacterLimit: number;
  },
): AgentMemorySelection | null {
  if (input.characterLimit <= 0) return null;
  if (trigger.kind === "session_start")
    return selectAgentMemoryAtStart({
      // Session start lists what reaches the agent; a handed-over entry came with its own line.
      entries: memory.entries.filter((stored) => !memory.handed.has(stored.itemId)),
      states: memory.states,
      conversationId: input.conversationId,
      characterLimit: input.characterLimit,
      relevantPaths: memory.workPaths ?? [],
    });
  if (trigger.kind === "prompt") return null;
  return selectAgentMemoryForAction({
    entries: memory.entries,
    states: memory.states,
    trigger,
    given: { delivered: input.delivered, before: input.givenBefore ?? {} },
    characterLimit: input.characterLimit,
    aboveCharacterLimit: input.aboveCharacterLimit,
  });
}

/** What a prompt recalls by structure: an anchor, a commit, a path, or a subject it names. */
export async function memoryForPrompt(
  memory: SessionMemory | null,
  others: readonly DeliverableAgentMemory[],
  input: {
    prompt: string;
    executionRoot: string;
    delivered: Readonly<Record<string, string>>;
    characterLimit: number;
  },
): Promise<AgentMemorySelection> {
  const repository = (await originGitHubRepository(input.executionRoot)) ?? "";
  const promptAnchors = findAnchors(input.prompt, repository);
  const recalled =
    memory === null
      ? null
      : selectAgentMemoryRecall({
          entries: memory.entries,
          states: memory.states,
          prompt: input.prompt,
          promptAnchors,
          delivered: input.delivered,
          characterLimit: input.characterLimit,
        });
  // ADR-0693 handoff: other agents' entries on what the prompt names, as subject lines.
  const handoff = selectAgentMemoryHandoff({
    entries: others,
    prompt: input.prompt,
    promptAnchors,
    delivered: input.delivered,
    characterLimit: input.characterLimit - (recalled?.text.length ?? 0) - 2,
  });
  const parts = [recalled, handoff].filter((part): part is AgentMemorySelection => part !== null);
  return {
    text: parts
      .map((part) => part.text)
      .filter((text) => text !== "")
      .join("\n\n"),
    selectedMemoryIds: parts.flatMap((part) => part.selectedMemoryIds),
    loadedMemory: parts.flatMap((part) => part.loadedMemory),
    omittedMemory: parts.flatMap((part) => part.omittedMemory),
    deliveredText: Object.assign({}, ...parts.map((part) => part.deliveredText)),
  };
}

/**
 * A prompt's recall for an agent session, on every prompt: entries whose anchors, commits, paths,
 * or subject the prompt names, once per session, recorded as a `prompt` delivery. Nothing for a
 * session without an agent identity, for a prompt nobody wrote, or for a store that does not record memory yet.
 */
export async function deliverPromptMemory(input: {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  agentId: string | null;
  /** Null for a prompt nobody wrote, which recalls nothing (ADR-1112). */
  prompt: string | null;
  /** Asked once the memory is read, so the read runs beside what the room depends on. */
  characterLimit: () => Promise<number>;
  /** Receives the write that marks these entries as delivered; without it, it is written at once. */
  holdMark?: HoldDeliveredMark;
  /** The provider transcript, where the observer later checks what reached the model. */
  transcriptPath?: string;
  /**
   * Receives the store's last event sequence as soon as the store opens, before the recall, so a
   * recall the deadline cuts still keeps where the turn's deliveries start (pli_0411f564).
   */
  opened?: (knowledgeSeq: number) => void;
  /** The hook's deadline on the performance clock, which the plan ledger's read yields to. */
  deadlineMs: number;
  now: Date;
}): Promise<string | null> {
  if (input.agentId === null) return null;
  const storage = await openHookKnowledgeStore(input.evidenceRoot);
  try {
    const seq = storage.events.latestSeq?.();
    if (seq !== undefined) input.opened?.(seq ?? 0);
    const { prompt } = input;
    if (prompt === null || !agentMemoryWritable(storage)) return null;
    const readSession = () =>
      readTerminalKnowledgeSession(input.evidenceRoot, input.provider, input.providerSessionId);
    // ADR-0726: the recall runs beside the prompt hook's other work, which the process's clocks
    // would count too, so its delivery records its size and no selection time.
    const memory = await readSessionMemory({
      ...input,
      storage,
      delivered: (await readSession()).delivered,
    });
    const others = (await readAgentMemory(storage, null)).entries.filter(
      (stored) => stored.entry.level === "agent" && stored.entry.agentId !== input.agentId,
    );
    const characterLimit = await input.characterLimit();
    // The room is known once the prompt's rules are recorded, which this session file holds too, so
    // it is read again: writing back what was read before would forget that they were delivered.
    const session = await readSession();
    const recalled = await memoryForPrompt(memory, others, {
      prompt,
      executionRoot: input.executionRoot,
      delivered: session.delivered,
      characterLimit,
    });
    if (recalled.selectedMemoryIds.length === 0) return null;
    const turnDigest = sha256(
      `${input.providerSessionId}\0prompt-memory:${input.now.toISOString()}`,
    );
    const version = readKnowledgeStore(storage).version;
    if (input.transcriptPath !== undefined)
      await leaveForObservation(
        input.evidenceRoot,
        {
          provider: input.provider,
          providerSessionId: input.providerSessionId,
          transcriptPath: input.transcriptPath,
        },
        {
          turnDigest,
          version,
          deliveredAt: input.now.toISOString(),
          transcriptOffset: (await lstat(input.transcriptPath).catch(() => null))?.size ?? 0,
          rules: [],
          memory: recalled.loadedMemory.map((load) => ({
            itemId: load.itemId,
            // A handoff line is marked `subject:<hash>` in the session; the entry's hash is the rest.
            contentHash: (recalled.deliveredText[load.itemId] ?? "").replace(/^subject:/u, ""),
            form: load.form,
          })),
        },
        input.now,
      );
    // Added to the state as it is then: the prompt's rules may be marked in between.
    const mark = async () => {
      const current = await readSession();
      await writeTerminalKnowledgeSession(
        input.evidenceRoot,
        input.provider,
        input.providerSessionId,
        { ...current, delivered: { ...current.delivered, ...recalled.deliveredText } },
        input.now,
      );
    };
    if (input.holdMark === undefined) await mark();
    else input.holdMark(mark);
    recordKnowledgeDelivery(
      storage,
      {
        sessionDigest: sha256(input.providerSessionId),
        subagentDigest: null,
        agentId: input.agentId,
        adapter: input.provider,
        turnDigest,
        version,
        trigger: "prompt",
        decision: "context",
        selectedRuleIds: [],
        loadedRuleIds: [],
        omittedRules: [],
        // It carries no rule, which a record without the field would leave unknown (ADR-0853).
        ruleForms: [],
        outputCharacters: recalled.text.length,
        memory: {
          selectedMemoryIds: recalled.selectedMemoryIds,
          loadedMemory: recalled.loadedMemory,
          omittedMemory: recalled.omittedMemory,
        },
        memoryCharacters: recalled.text.length,
      },
      input.now,
    );
    return recalled.text === "" ? null : recalled.text;
  } finally {
    await storage.close();
  }
}
