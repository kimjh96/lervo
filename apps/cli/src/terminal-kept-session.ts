// The state one knowledge delivery reads and keeps for the context its answer goes to: adjusted
// first, written only when it changed, and kept even when the delivery fails (ADR-0989).
import {
  withProcessCostScope as step,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import {
  knowledgeSubagentKey,
  readTerminalKnowledgeSession,
  withDeliveryChanges,
  writeTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";

/** Which context's state it is, and how the caller adjusts it. */
interface SessionStateInput {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  /** The subagent whose own context it is (ADR-0941); absent for the session's. */
  subagentId?: string;
  session?: (session: TerminalKnowledgeSession) => TerminalKnowledgeSession;
}

const subagentKeyOf = ({ subagentId }: SessionStateInput): string | null =>
  subagentId === undefined ? null : knowledgeSubagentKey(subagentId);

/** The session's state as `session` adjusted it, and the writes this delivery makes of it. */
export interface KeptSession {
  adjusted: TerminalKnowledgeSession;
  /** Keeps the state of the context the answer goes to, unless the disk already holds it. */
  keep: (session: TerminalKnowledgeSession) => Promise<void>;
  /**
   * Adds what `session` changed since it was adjusted to the state the disk holds by then: a mark
   * held until its answer goes out must not undo what another prompt marked meanwhile.
   */
  add: (session: TerminalKnowledgeSession) => Promise<void>;
}

/** Reads the state of the context the answer goes to, and adjusts it as the caller asks. */
export async function readKeptSession(input: SessionStateInput): Promise<KeptSession> {
  const read = () =>
    step("session_read", () =>
      readTerminalKnowledgeSession(
        input.evidenceRoot,
        input.provider,
        input.providerSessionId,
        subagentKeyOf(input),
      ),
    );
  const write = (session: TerminalKnowledgeSession) =>
    step("session_write", () =>
      writeTerminalKnowledgeSession(
        input.evidenceRoot,
        input.provider,
        input.providerSessionId,
        session,
        subagentKeyOf(input),
      ),
    );
  const stored = await read();
  const adjusted = input.session?.(stored) ?? stored;
  let onDisk = JSON.stringify(stored);
  return {
    adjusted,
    keep: async (session) => {
      const next = JSON.stringify(session);
      if (next === onDisk) return;
      await write(session);
      onDisk = next;
    },
    add: async (session) => {
      const current = await read();
      const next = withDeliveryChanges(current, { before: adjusted, after: session });
      if (JSON.stringify(next) !== JSON.stringify(current)) await write(next);
    },
  };
}

/**
 * A delivery that fails after `session` adjusted the state still keeps the adjustment, as one past
 * its deadline does: a compaction's emptied delivered set must outlive a failed record, or the
 * rules the model lost stay marked as delivered (pli_dcd2902f). The delivery's own failure is
 * rethrown; a failed write beside it is thrown with it. Its answer never went out, so a state that
 * counts what the answer carried is put back too.
 */
export async function keepAdjustment(
  state: Pick<KeptSession, "adjusted" | "keep">,
  failure: unknown,
): Promise<void> {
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
