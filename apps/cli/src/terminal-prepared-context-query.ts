import type { ProjectStorage } from "@lervo/project-storage";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import type { UnmanagedTerminalCoordinates } from "./terminal-hook-contract.js";

type TerminalEvent = ReturnType<ProjectStorage["events"]["list"]>[number];

const PREPARED_TYPES = ["terminal.context.prepared"] as const;

function preparedContextMatches(
  event: TerminalEvent,
  coordinates: UnmanagedTerminalCoordinates,
  provider: TerminalIntegrationProvider,
  notAfter: Date | undefined,
): boolean {
  if (notAfter !== undefined && Date.parse(event.occurredAt) > notAfter.getTime()) return false;
  if (
    event.type !== PREPARED_TYPES[0] ||
    event.runId !== coordinates.runId ||
    event.actor.kind !== "provider" ||
    event.actor.provider !== provider
  )
    return false;
  const payload = event.payload as Record<string, unknown>;
  if (payload.providerSessionDigest !== coordinates.providerSessionDigest) return false;
  return (
    coordinates.providerTurnDigest === null ||
    payload.providerTurnDigest === coordinates.providerTurnDigest
  );
}

/**
 * The first page holds one context, since a Stop nearly always wants its run's latest. Only a turn
 * named by its digest, a run that holds another session's contexts, or a Stop that the next prompt
 * overtook reads the wider pages.
 */
const LATEST_PAGE = 1;
const EARLIER_PAGE = 100;
const FORWARD_PAGE = 1000;

/**
 * The latest prepared context of this provider turn, read back from the run's newest event, so the
 * cost follows what the run recorded since that context and not the session's or the store's
 * history. With `notAfter`, the time a `Stop` was called, a later prompt's context is passed over: it
 * is the next turn's, recorded while that `Stop` still ran.
 */
export function findLatestPreparedContext(
  events: ProjectStorage["events"],
  coordinates: UnmanagedTerminalCoordinates,
  provider: TerminalIntegrationProvider,
  notAfter?: Date,
): TerminalEvent | null {
  if (events.listNewestFirst === undefined)
    return latestByForwardPages(events, coordinates, provider, notAfter);
  let beforeSeq: number | undefined;
  let limit: number = LATEST_PAGE;
  while (true) {
    const page = events.listNewestFirst({
      runId: coordinates.runId,
      types: PREPARED_TYPES,
      limit,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    const found = page.find((event) =>
      preparedContextMatches(event, coordinates, provider, notAfter),
    );
    if (found !== undefined) return found;
    if (page.length < limit) return null;
    beforeSeq = page.at(-1)!.seq;
    limit = EARLIER_PAGE;
  }
}

/** The same answer from a store that cannot read newest first, over the whole run. */
function latestByForwardPages(
  events: ProjectStorage["events"],
  coordinates: UnmanagedTerminalCoordinates,
  provider: TerminalIntegrationProvider,
  notAfter: Date | undefined,
): TerminalEvent | null {
  let afterSeq = 0;
  let found: TerminalEvent | null = null;
  while (true) {
    const page = events.list({
      runId: coordinates.runId,
      afterSeq,
      limit: FORWARD_PAGE,
      types: PREPARED_TYPES,
    });
    for (const event of page) {
      afterSeq = event.seq;
      if (preparedContextMatches(event, coordinates, provider, notAfter)) found = event;
    }
    if (page.length < FORWARD_PAGE) return found;
  }
}
