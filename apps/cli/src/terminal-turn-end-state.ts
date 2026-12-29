// What a context's knowledge state keeps once its turn ended. Pure: the turn's end writes it.
import { filesLastWritten, type TerminalKnowledgeSession } from "./terminal-knowledge-session.js";

/**
 * A context's state once its turn ended, and what the turn left in it. With `remembers`, the files
 * of its last turn that wrote stay, with an earlier turn's whose rules are still due, and so do the
 * kinds of action its calls named, so an emptied context gets their rules back (ADR-1054, ADR-1078).
 */
export function withoutTurnFields(
  state: TerminalKnowledgeSession,
  remembers: boolean,
): {
  next: TerminalKnowledgeSession;
  /** Whether a command may have written files that no look accounted for. */
  uncounted: boolean;
  changed: boolean;
} {
  const lastWrittenPaths = remembers ? filesLastWritten(state) : undefined;
  const {
    writtenPaths,
    lastWrittenPaths: _older,
    everyReplyRecorded,
    unprovenWrites,
    committedElsewhere,
    heldBefore: _goesWithUnproven,
    writtenRulesDue,
    actionsTaken,
    ...rest
  } = state;
  const uncounted = unprovenWrites !== undefined || committedElsewhere !== undefined;
  const stillDue = writtenRulesDue === true && lastWrittenPaths !== undefined;
  const next = {
    ...rest,
    ...(lastWrittenPaths === undefined ? {} : { lastWrittenPaths }),
    ...(stillDue ? { writtenRulesDue: true as const } : {}),
    ...(remembers && actionsTaken !== undefined ? { actionsTaken } : {}),
  };
  const ended = [
    writtenPaths,
    everyReplyRecorded,
    stillDue ? undefined : writtenRulesDue,
    remembers ? undefined : actionsTaken,
  ];
  return { next, uncounted, changed: uncounted || ended.some((field) => field !== undefined) };
}
