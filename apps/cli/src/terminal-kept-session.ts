// The state one knowledge delivery reads and keeps for the context its answer goes to: adjusted
// first, written only when it changed, and kept even when the delivery fails (ADR-0989).
import {
  withProcessCostScope as step,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import {
  knowledgeSubagentKey,
  mergeTerminalKnowledgeSession,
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
  now: Date;
  /** The subagent whose own context it is (ADR-0941); absent for the session's. */
  subagentId?: string;
  session?: (session: TerminalKnowledgeSession) => TerminalKnowledgeSession;
}

const subagentKeyOf = ({ subagentId }: SessionStateInput): string | null =>
  subagentId === undefined ? null : knowledgeSubagentKey(subagentId);

/** The session's state as `session` adjusted it, and the writes this delivery makes of it. */
export interface KeptSession {
  /** What the state holds even when this delivery's answer goes nowhere. */
  readonly adjusted: TerminalKnowledgeSession;
  /**
   * Leaves the disk with the adjustment and without what `add` marked. The adjustment replaces the
   * whole state, once: one that empties the state must leave nothing the model lost (ADR-0989).
   */
  keepAdjusted: () => Promise<void>;
  /**
   * Adds what `session` changed since it was adjusted to the state the disk holds by then: the
   * hooks of calls made at once, and a mark held until its answer goes out, must not undo what
   * another hook marked meanwhile.
   */
  add: (session: TerminalKnowledgeSession) => Promise<void>;
  /**
   * Writes at once what `after` adds to `before` because the context holds it already, such as the
   * rules a session start printed. It stays true whatever comes of this answer, and its evidence is
   * read only once, so `adjusted` holds it from here on.
   */
  carry: (before: TerminalKnowledgeSession, after: TerminalKnowledgeSession) => Promise<void>;
}

/** Reads the state of the context the answer goes to, and adjusts it as the caller asks. */
export async function readKeptSession(input: SessionStateInput): Promise<KeptSession> {
  const context = [input.evidenceRoot, input.provider, input.providerSessionId] as const;
  const subagentKey = subagentKeyOf(input);
  const merge = (before: TerminalKnowledgeSession, after: TerminalKnowledgeSession) =>
    step("session_write", () =>
      mergeTerminalKnowledgeSession(...context, { before, after }, input.now, subagentKey),
    );
  const stored = await step("session_read", () =>
    readTerminalKnowledgeSession(...context, subagentKey),
  );
  let adjusted = input.session?.(stored) ?? stored;
  let adjustmentDue = JSON.stringify(adjusted) !== JSON.stringify(stored);
  let added: TerminalKnowledgeSession | null = null;
  const writeAdjustment = async () => {
    if (!adjustmentDue) return;
    await step("session_write", () =>
      writeTerminalKnowledgeSession(...context, adjusted, input.now, subagentKey),
    );
    adjustmentDue = false;
  };
  return {
    get adjusted() {
      return adjusted;
    },
    keepAdjusted: async () => {
      if (added !== null) await merge(added, adjusted);
      added = null;
      await writeAdjustment();
    },
    add: async (session) => {
      await writeAdjustment();
      await merge(adjusted, session);
      added = session;
    },
    carry: async (before, after) => {
      if (after === before) return;
      await merge(before, after);
      adjusted = withDeliveryChanges(adjusted, { before, after });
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
  state: Pick<KeptSession, "keepAdjusted">,
  failure: unknown,
): Promise<void> {
  try {
    await state.keepAdjusted();
  } catch (writeFailure) {
    throw new AggregateError(
      [failure, writeFailure],
      "The delivery failed, and so did keeping its session adjustment.",
      { cause: writeFailure },
    );
  }
}
