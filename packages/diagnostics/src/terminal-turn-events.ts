// The events a terminal coverage report is made of: the newest prepared contexts, then what their
// own runs recorded after them. Its cost follows the turns shown, never the length of history.
import type { EventEnvelope } from "@lervo/schemas";
import type { EventStore } from "@lervo/storage-contract";

const CONTEXT = "terminal.context.prepared";
const TURN_EVENTS = [
  CONTEXT,
  "terminal.reference.observed",
  "terminal.turn.observed",
  "execution.stages.observed",
];
const PAGE = 1000;

type TerminalEvents = Pick<EventStore, "list" | "listNewestFirst">;

/** The newest `limit` prepared contexts, newest first, of `provider` when given. */
export function newestTerminalContexts(
  events: TerminalEvents,
  limit: number,
  provider?: "codex" | "claude",
): EventEnvelope[] {
  if (events.listNewestFirst === undefined)
    throw new TypeError("Terminal coverage needs a store that reads its newest events first.");
  const contexts: EventEnvelope[] = [];
  // Without a provider every context matches, so the first page is the answer.
  const pageSize = provider === undefined ? limit : PAGE;
  let beforeSeq: number | undefined;
  while (contexts.length < limit) {
    const page = events.listNewestFirst({
      types: [CONTEXT],
      limit: pageSize,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    contexts.push(
      ...page.filter((event) => provider === undefined || event.actor.provider === provider),
    );
    if (page.length < pageSize) break;
    beforeSeq = page.at(-1)!.seq;
  }
  return contexts.slice(0, limit);
}

/**
 * The terminal events of the contexts' runs, run by run in sequence order, each from its oldest
 * context shown. A provider session is one run, and a turn can be recorded after its session's next
 * prompt, so a run is read to its end.
 */
export function terminalEventsOfRuns(
  events: TerminalEvents,
  contexts: readonly EventEnvelope[],
): EventEnvelope[] {
  const oldest = new Map<string, number>();
  for (const { runId, seq } of contexts)
    oldest.set(runId, Math.min(seq, oldest.get(runId) ?? Number.MAX_SAFE_INTEGER));
  const found: EventEnvelope[] = [];
  for (const [runId, contextSeq] of oldest) {
    let afterSeq = contextSeq - 1;
    for (let more = true; more;) {
      const page = events.list({ runId, types: TURN_EVENTS, afterSeq, limit: PAGE });
      found.push(...page);
      more = page.length === PAGE;
      if (more) afterSeq = page.at(-1)!.seq;
    }
  }
  return found;
}
