// A turn's boundaries in the session's state and its rule checks' records (pli_c15a8772): a prompt
// starts a turn and ends one whose Stop never ran, a Stop ends it, a write whose hook did not
// finish is counted, and the observer that runs after a `Stop` records each ended turn as
// `knowledge.turn.rules_checked`.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  sha256,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  recordKnowledgeTurnRulesChecked,
  turnRulesCheckedWritable,
  type KnowledgeTurnRuleMissing,
} from "@lervo/repository-knowledge-runtime";

import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import {
  listEndedTurnRuleChecks,
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import {
  withTurnChecksEnded,
  withUncheckedWrite,
  type EndedTurnRuleChecks,
} from "./terminal-turn-rules.js";

/**
 * A prompt of a session whose pre-tool hook ran starts a turn: the paths a change lists are only
 * the ones this turn writes, and a turn whose Stop never ran ends here. With `reset`, a provider
 * with no observable compaction starts the prompt from an empty delivered set, and its tool calls
 * bring the rules again.
 */
export async function startPromptTurn(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  current: TerminalKnowledgeSession;
  reset: boolean;
}): Promise<void> {
  const { writtenPaths, ...rest } = input.current;
  const next = withTurnChecksEnded(rest, {
    provider: input.provider,
    providerSessionId: input.providerSessionId,
    endedBy: "next_prompt",
  });
  if (
    writtenPaths === undefined &&
    next === rest &&
    !(input.reset && Object.keys(input.current.delivered).length > 0)
  )
    return;
  await writeTerminalKnowledgeSession(
    input.evidenceRoot,
    input.provider,
    input.providerSessionId,
    input.reset ? { ...next, ...EMPTY_KNOWLEDGE_DELIVERY_SESSION } : next,
  );
}

/** Ends the session's running turn, if it wrote, so the observer records it. */
export async function endTurnRuleChecks(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  endedBy: EndedTurnRuleChecks["endedBy"];
}): Promise<void> {
  const current = await readTerminalKnowledgeSession(
    input.evidenceRoot,
    input.provider,
    input.providerSessionId,
  );
  if (current.turnChecks === undefined) return;
  await writeTerminalKnowledgeSession(
    input.evidenceRoot,
    input.provider,
    input.providerSessionId,
    withTurnChecksEnded(current, {
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      endedBy: input.endedBy,
    }),
  );
}

/** How long ending the turn's rule checks may add to a `Stop`. */
const TURN_RULES_END_MS = 500;

/**
 * A `Stop` ends the turn's rule checks, so the observer it launches records them. One that cannot
 * end them in time leaves them running, and the next prompt ends them as `next_prompt`.
 */
export async function endTurnRuleChecksAtStop(input: {
  workingDirectory: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
}): Promise<void> {
  await withinTerminalDeadline(
    performance.now() + TURN_RULES_END_MS,
    "turn_rules_end",
    async () => {
      const { evidenceRoot } = await resolveTerminalRoots(input.workingDirectory);
      await endTurnRuleChecks({ ...input, evidenceRoot, endedBy: "stop" });
    },
  ).catch(() => undefined);
}

/** How long counting a write that ran unchecked may add to a hook that already ran out. */
const UNCHECKED_WRITE_MS = 1_000;

/** Adds each write of `calls` to the running turn as one that ran without a check. */
export async function addUncheckedWrites(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  calls: readonly TerminalKnowledgeCall[];
  now: Date;
}): Promise<void> {
  const writes = input.calls.filter((call) => call.kind === "write").length;
  if (writes === 0) return;
  let session = await readTerminalKnowledgeSession(
    input.evidenceRoot,
    input.provider,
    input.providerSessionId,
  );
  for (let index = 0; index < writes; index += 1) session = withUncheckedWrite(session, input.now);
  await writeTerminalKnowledgeSession(
    input.evidenceRoot,
    input.provider,
    input.providerSessionId,
    session,
  );
}

/**
 * Counts each write of a call the pre-tool hook let run without finishing its check (owner rule
 * `rule_71ba2fb394f82b0827829cd2`). A count that cannot be written in time is lost, and the turn's
 * record then shows fewer unchecked writes than ran.
 */
export async function countUncheckedWrites(input: {
  workingDirectory: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  calls: readonly TerminalKnowledgeCall[];
  now: Date;
}): Promise<void> {
  if (!input.calls.some((call) => call.kind === "write")) return;
  await withinTerminalDeadline(
    performance.now() + UNCHECKED_WRITE_MS,
    "unchecked_write",
    async () => {
      const { evidenceRoot } = await resolveTerminalRoots(input.workingDirectory);
      await addUncheckedWrites({ ...input, evidenceRoot });
    },
  ).catch(() => undefined);
}

/** The event's fields for one ended turn: rules held in full, and the rest with their reason. */
export function endedTurnRecord(ended: EndedTurnRuleChecks) {
  const entries = Object.entries(ended.rules);
  return {
    sessionDigest: sha256(ended.providerSessionId),
    agentId: ended.agentId,
    adapter: ended.provider,
    turnDigest: sha256(`${ended.providerSessionId}\0turn:${ended.startedAt}`),
    endedBy: ended.endedBy,
    version: ended.version,
    writtenPaths: ended.writtenPaths,
    uncheckedWrites: ended.uncheckedWrites,
    heldRuleIds: entries.filter(([, state]) => state === "held").map(([ruleId]) => ruleId),
    missingRules: entries.flatMap(([itemId, state]) =>
      state === "held" ? [] : [{ itemId, reason: state as KnowledgeTurnRuleMissing }],
    ),
    uncountedRules: ended.uncountedSelections,
  };
}

/**
 * Records every ended turn of this checkout's sessions and takes it out of the session's state.
 * Below writer schema 23 nothing records it, so ended turns are dropped: the record starts once
 * the repository selects 23. A turn recorded again, because a hook's state write brought it back,
 * is the same event.
 */
export async function recordEndedTurnRuleChecks(
  storage: KnowledgeStoreStorage,
  evidenceRoot: string,
  now: Date,
): Promise<number> {
  const ended = await listEndedTurnRuleChecks(evidenceRoot);
  const writable = turnRulesCheckedWritable(storage);
  let recorded = 0;
  for (const turn of ended) {
    if (writable) {
      recordKnowledgeTurnRulesChecked(storage, endedTurnRecord(turn), now);
      recorded += 1;
    }
    // Re-read, so a turn the session ended meanwhile stays.
    const current = await readTerminalKnowledgeSession(
      evidenceRoot,
      turn.provider,
      turn.providerSessionId,
    );
    const rest = (current.endedTurnChecks ?? []).filter(
      (entry) => entry.startedAt !== turn.startedAt,
    );
    const { endedTurnChecks: _recorded, ...session } = current;
    await writeTerminalKnowledgeSession(
      evidenceRoot,
      turn.provider,
      turn.providerSessionId,
      rest.length === 0 ? session : { ...session, endedTurnChecks: rest },
    );
  }
  return recorded;
}
