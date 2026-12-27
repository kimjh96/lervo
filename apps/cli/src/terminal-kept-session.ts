// The state one delivery keeps of its session: the adjustment the hook made to it, the write that
// skips what the disk already holds, and what a delivery that fails still keeps (ADR-0989). It lives
// outside the knowledge store, so a store that cannot open or record never loses it.
import {
  withProcessCostScope as step,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import {
  knowledgeSubagentKey,
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";

/** Whose state it is, and how the hook adjusts it before the delivery. */
export interface KeptSessionInput {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  /** The subagent whose context the answer goes to, when it is not the session's own (ADR-0941). */
  subagentId?: string;
  session?: (current: TerminalKnowledgeSession) => TerminalKnowledgeSession;
}

/** The session's state as `session` adjusted it, and the writes this delivery makes of it. */
export interface KeptSession {
  adjusted: TerminalKnowledgeSession;
  /** Keeps the state of the context the answer goes to, unless the disk already holds it. */
  keep: (session: TerminalKnowledgeSession) => Promise<void>;
}

/** Reads the session's state and adjusts it; nothing is written until `keep`. */
export async function readKeptSession(input: KeptSessionInput): Promise<KeptSession> {
  const subagentKey =
    input.subagentId === undefined ? null : knowledgeSubagentKey(input.subagentId);
  const stored = await step("session_read", () =>
    readTerminalKnowledgeSession(
      input.evidenceRoot,
      input.provider,
      input.providerSessionId,
      subagentKey,
    ),
  );
  const adjusted = input.session?.(stored) ?? stored;
  let onDisk = JSON.stringify(stored);
  return {
    adjusted,
    keep: async (session) => {
      const next = JSON.stringify(session);
      if (next === onDisk) return;
      await step("session_write", () =>
        writeTerminalKnowledgeSession(
          input.evidenceRoot,
          input.provider,
          input.providerSessionId,
          session,
          subagentKey,
        ),
      );
      onDisk = next;
    },
  };
}

/** The session's state without the ending it last recorded, so the next one is recorded again. */
export function withoutRecordedEnding(session: TerminalKnowledgeSession): TerminalKnowledgeSession {
  const { everyReplyRecorded, ...rest } = session;
  return everyReplyRecorded === undefined ? session : rest;
}

/**
 * A delivery that fails after `session` adjusted the state still keeps the adjustment, as one past
 * its deadline does: a compaction's emptied delivered set must outlive a failed record, or the
 * rules the model lost stay marked as delivered (pli_dcd2902f). The delivery's own failure is
 * rethrown; a failed write beside it is thrown with it. Its answer never went out, so a state that
 * counts what the answer carried is put back too.
 */
export async function keepAdjustment(state: KeptSession, failure: unknown): Promise<void> {
  try {
    await state.keep(state.adjusted);
  } catch (writeFailure) {
    throw new AggregateError(
      [failure, writeFailure],
      "The delivery failed, and so did keeping its session adjustment.",
      { cause: writeFailure },
    );
  }
}
