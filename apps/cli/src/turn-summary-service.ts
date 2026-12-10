// `turn.summary`: what the core recorded about each turn of a workspace's hosted session (Lervo ADE
// sessions, "The turn summary"). A hosted turn has no provider turn ID, so a turn is the session's
// first prepared prompt context between the time the interface sent its message and the turn's
// end. Every field comes from the repository's records, read on demand.
import {
  openKnowledgeStoreStorage,
  openProjectStorage,
  type ProjectStorage,
} from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { knowledgeStoreWritable } from "@lervo/repository-knowledge-runtime";
import type { EventEnvelope } from "@lervo/schemas";
import type { TurnSummary, TurnSummaryResult } from "@lervo/session-host-contract";

import { CommandFailure } from "./command-error-output.js";
import { deliveredOwnerRules, type KnowledgeDeliveryRecords } from "./turn-summary-owner-rules.js";
import { knowledgeObservable } from "./terminal-knowledge-reading.js";
import { terminalProviderSessionDigest } from "./terminal-event-coordinates.js";
import { locateWorkspaceSession } from "./workspace-launch-service.js";

/** Turns one request summarizes at most. */
const MAX_TURNS = 20;
/** How long before the interface's message time a prompt's context may be recorded: clock skew. */
const CLOCK_SKEW_MS = 5_000;
const PAGE = 500;
const MAX_SEARCHED_PATHS = 10;
/** How long before its first prompt a session's start delivery is looked for. */
const SESSION_START_REACH_MS = 60 * 60 * 1000;
const WORKSPACE = /^[A-Za-z0-9_-]{1,64}$/u;

type Payload = Record<string, unknown>;

const payload = (event: EventEnvelope) => event.payload as Payload;
const timeOf = (event: EventEnvelope) => Date.parse(event.occurredAt);
const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/**
 * A turn the interface names: when its message was sent, when the turn ended, if it did, and when
 * the previous turn ended, if the interface knows. Nothing of this turn precedes the previous end.
 */
export interface TurnWindow {
  readonly startedAtMs: number;
  readonly endedAtMs?: number;
  readonly previousEndedAtMs?: number;
}

const instant = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * Where a turn's prompt context may be recorded: from the previous turn's end when the interface
 * names it, otherwise from 5 s before the turn's message, for a prompt the timeline shows late.
 */
const opensAt = (window: TurnWindow) =>
  window.previousEndedAtMs ?? window.startedAtMs - CLOCK_SKEW_MS;

/**
 * Whether `event` is a prompt context of the session that the request's turns can name. The first
 * one bounds every read: no usage or change before it belongs to a requested turn.
 */
const nameableContext =
  (digest: string, windows: readonly TurnWindow[]) => (event: EventEnvelope) =>
    event.type === "terminal.context.prepared" &&
    payload(event).providerSessionDigest === digest &&
    timeOf(event) >= opensAt(windows[0]!);

function turnWindows(arguments_: Record<string, unknown>): {
  workspaceId: string;
  windows: TurnWindow[];
} {
  const { workspaceId, turns } = arguments_;
  const windows: TurnWindow[] = [];
  for (const turn of Array.isArray(turns) ? turns : []) {
    const { startedAtMs, endedAtMs, previousEndedAtMs } = (turn ?? {}) as Record<string, unknown>;
    const previous = windows.at(-1);
    if (
      !instant(startedAtMs) ||
      (previous !== undefined && previous.startedAtMs > startedAtMs) ||
      (endedAtMs !== undefined && (!instant(endedAtMs) || endedAtMs < startedAtMs)) ||
      (previousEndedAtMs !== undefined &&
        (!instant(previousEndedAtMs) || previousEndedAtMs > startedAtMs))
    ) {
      windows.length = 0;
      break;
    }
    windows.push({
      startedAtMs,
      ...(endedAtMs === undefined ? {} : { endedAtMs }),
      ...(previousEndedAtMs === undefined ? {} : { previousEndedAtMs }),
    });
  }
  if (
    typeof workspaceId !== "string" ||
    !WORKSPACE.test(workspaceId) ||
    windows.length === 0 ||
    windows.length !== (Array.isArray(turns) ? turns.length : 0) ||
    windows.length > MAX_TURNS
  )
    throw new CommandFailure(
      "turn_summary_invalid",
      "turn.summary takes workspaceId and 1 to 20 turns with ascending startedAtMs, any endedAtMs not before it, and any previousEndedAtMs not after it.",
    );
  return { workspaceId, windows };
}

const timeOfFirstContext = (session: readonly EventEnvelope[]) => {
  const first = session.find((event) => event.type === "terminal.context.prepared");
  return first === undefined ? undefined : timeOf(first);
};

/** Every event of `types`, in the run when one is named, after `from`, oldest first. */
function runEvents(
  storage: Pick<ProjectStorage, "events">,
  runId: string | undefined,
  types: readonly string[],
  from = 0,
): EventEnvelope[] {
  const events: EventEnvelope[] = [];
  let afterSeq = from;
  for (;;) {
    const page = storage.events.list({
      ...(runId === undefined ? {} : { runId }),
      types,
      afterSeq,
      limit: PAGE,
    });
    events.push(...page);
    if (page.length < PAGE) return events;
    afterSeq = page.at(-1)!.seq;
  }
}

function summary(
  context: EventEnvelope,
  observed: EventEnvelope | undefined,
  selected: readonly EventEnvelope[],
  change: EventEnvelope | undefined,
  usage: readonly EventEnvelope[],
  ownerRules: ReturnType<typeof deliveredOwnerRules>,
): TurnSummary {
  const searched = selected.filter((event) => payload(event).origin === "agent_query");
  const given = selected.length - searched.length;
  const outcome = observed === undefined ? {} : payload(observed);
  const totals = usage.reduce(
    (sum, event) => {
      const used = (payload(event).usage ?? {}) as Payload;
      const cost = payload(event).costUsd;
      return {
        inputTokens: sum.inputTokens + (count(used.inputTokens) ?? 0),
        cachedInputTokens: sum.cachedInputTokens + (count(used.cachedInputTokens) ?? 0),
        outputTokens: sum.outputTokens + (count(used.outputTokens) ?? 0),
        costUsd: typeof cost === "number" && sum.costUsd !== null ? sum.costUsd + cost : null,
      };
    },
    { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: 0 as number | null },
  );
  const workstreamRevision = count(payload(context).workstreamRevision);
  const finalRevision = count(outcome.finalWorkstreamRevision);
  const changedPaths = change === undefined ? undefined : count(payload(change).changedPathCount);
  const ending = text(outcome.ending);
  const { costUsd, ...tokens } = totals;
  return {
    given: {
      documents: given,
      ...(workstreamRevision === undefined ? {} : { workstreamRevision }),
      ...(ownerRules === undefined ? {} : { ownerRules }),
    },
    searched: {
      documents: searched.length,
      paths: searched
        .map((event) => text(payload(event).path))
        .filter((path): path is string => path !== undefined)
        .slice(0, MAX_SEARCHED_PATHS),
    },
    cited: count(outcome.referenceCount) ?? 0,
    outcome: {
      repositoryChanged: outcome.repositoryChanged === true,
      ...(changedPaths === undefined ? {} : { changedPaths }),
      ...(finalRevision === undefined ? {} : { workstreamRevision: finalRevision }),
      completion: text(outcome.completionResult) ?? "not_checked",
      ...(ending === undefined ? {} : { ending }),
      ...(outcome.repositoryObservation === "unobserved"
        ? { repositoryObservation: "unobserved" as const }
        : {}),
    },
    ...(usage.length === 0
      ? {}
      : { usage: { ...tokens, ...(costUsd === null ? {} : { costUsd }) } }),
  };
}

/**
 * Summarizes the turns `windows` name from a session's records: its prepared contexts,
 * turn observations, and selections, and the repository's usage and change records.
 */
export function summarizeSessionTurns(
  records: {
    readonly session: readonly EventEnvelope[];
    readonly usage: readonly EventEnvelope[];
    readonly changes: readonly EventEnvelope[];
    /** Absent when the knowledge store records no deliveries, as before its writer is at 20. */
    readonly deliveries?: KnowledgeDeliveryRecords | undefined;
  },
  digest: string,
  windows: readonly TurnWindow[],
): TurnSummaryResult {
  const contexts = records.session.filter(nameableContext(digest, windows));
  const first = contexts[0];
  const sessionFirst = records.session.find(
    (event) =>
      event.type === "terminal.context.prepared" && payload(event).providerSessionDigest === digest,
  );
  const later = (events: readonly EventEnvelope[]) =>
    first === undefined ? [] : events.filter((event) => event.seq > first.seq);
  const usage = later(records.usage).filter(
    (event) => ((payload(event).hostedSession ?? {}) as Payload).providerSessionDigest === digest,
  );
  const changes = later(records.changes);
  const turns = windows.map((window, index) => {
    const start = window.startedAtMs;
    // A turn ends where it ended or where the next one starts, as the interface or the request's
    // order says. Its own records reach that end: the skew applies only before its message.
    const end = window.endedAtMs ?? windows[index + 1]?.startedAtMs ?? Number.POSITIVE_INFINITY;
    const within = (time: number) => time >= opensAt(window) && time < end;
    const context =
      window.previousEndedAtMs === undefined
        ? // A context at or after the message is this turn's; one in the skew before it is taken
          // only when none follows, and the latest, as an earlier one is the previous turn's.
          (contexts.find((event) => timeOf(event) >= start && timeOf(event) < end) ??
          contexts.findLast((event) => within(timeOf(event)) && timeOf(event) < start))
        : contexts.find((event) => within(timeOf(event)));
    if (context === undefined) return null;
    const observed = records.session.find(
      (event) =>
        event.type === "terminal.turn.observed" &&
        payload(event).contextEventId === context.eventId,
    );
    const selected = records.session.filter(
      (event) =>
        event.type === "context.selected" && payload(event).contextEventId === context.eventId,
    );
    const change =
      observed === undefined
        ? undefined
        : changes.find((event) => payload(event).sourceEventId === observed.eventId);
    const used = usage.filter((event) => timeOf(event) >= timeOf(context) && timeOf(event) < end);
    // The session start's delivery comes before any prompt: it belongs to the session's first turn.
    const opensSession = context.eventId === sessionFirst?.eventId;
    const delivered = records.deliveries?.recorded.filter(
      (event) =>
        within(timeOf(event)) ||
        (opensSession &&
          ["session_start", "launch"].includes(payload(event).trigger as string) &&
          timeOf(event) <= timeOf(context)),
    );
    const ownerRules =
      delivered === undefined ? undefined : deliveredOwnerRules(delivered, records.deliveries!);
    return summary(context, observed, selected, change, used, ownerRules);
  });
  return { turns };
}

/**
 * Summarizes the turns of the workspace's current hosted session that started at the given times,
 * from the repository's records. A turn the core did not record, such as one whose prompt hook did
 * not run, is null.
 */
export async function summarizeWorkspaceTurns(
  arguments_: Record<string, unknown>,
): Promise<TurnSummaryResult> {
  const { workspaceId, windows } = turnWindows(arguments_);
  const { previous, repositoryRoot } = await locateWorkspaceSession(workspaceId);
  const digest = terminalProviderSessionDigest(
    previous.provider as "claude" | "codex",
    previous.sessionId,
  );
  const runId = `run_unmanaged_${digest.slice("sha256:".length, "sha256:".length + 24)}`;
  const storage = await openProjectStorage(repositoryRoot);
  try {
    const session = runEvents(storage, runId, [
      "terminal.context.prepared",
      "terminal.turn.observed",
      "context.selected",
    ]);
    // Usage and changes are read only after the first context the request can name.
    const first = session.find(nameableContext(digest, windows));
    const after = first === undefined ? undefined : first.seq - 1;
    return summarizeSessionTurns(
      {
        session,
        deliveries: await sessionDeliveries(
          repositoryRoot,
          previous.sessionId,
          // The session start's delivery can precede its first prompt; an hour bounds the reach.
          Math.min(
            windows[0]!.startedAtMs,
            timeOfFirstContext(session) ?? windows[0]!.startedAtMs,
          ) - SESSION_START_REACH_MS,
        ),
        usage:
          after === undefined
            ? []
            : runEvents(storage, undefined, ["resource.usage.recorded"], after),
        changes:
          after === undefined
            ? []
            : runEvents(storage, undefined, ["repository.change.completed"], after),
      },
      digest,
      windows,
    );
  } finally {
    await storage.close();
  }
}

/**
 * Events of `types` recorded at or after `sinceMs`, oldest first. A store that reads newest first
 * stops at the first older page, so a request reads the recent records, not the whole history.
 */
function recentEvents(
  store: Pick<ProjectStorage, "events">,
  types: readonly string[],
  sinceMs: number,
): EventEnvelope[] {
  const newestFirst = store.events.listNewestFirst?.bind(store.events);
  if (newestFirst === undefined)
    return runEvents(store, undefined, types).filter((event) => timeOf(event) >= sinceMs);
  const events: EventEnvelope[] = [];
  let beforeSeq: number | undefined;
  for (;;) {
    const page = newestFirst({
      types,
      limit: PAGE,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    for (const event of page) {
      if (timeOf(event) < sinceMs) return events.reverse();
      events.push(event);
    }
    if (page.length < PAGE) return events.reverse();
    beforeSeq = page.at(-1)!.seq;
  }
}

/**
 * The session's owner-rule deliveries in the project's knowledge store, or nothing while that store
 * records none: a delivery is recorded only once the repository's writer is at schema 20.
 */
async function sessionDeliveries(
  repositoryRoot: string,
  providerSessionId: string,
  sinceMs: number,
): Promise<KnowledgeDeliveryRecords | undefined> {
  const store = await openKnowledgeStoreStorage(repositoryRoot).catch(() => undefined);
  if (store === undefined) return undefined;
  try {
    if (!knowledgeStoreWritable(store)) return undefined;
    // The delivery records the provider session only as this digest.
    const session = sha256(providerSessionId);
    const types = ["knowledge.delivery.recorded", "knowledge.delivery.observed"];
    const events = recentEvents(store, types, sinceMs).filter(
      (event) => payload(event).sessionDigest === session,
    );
    const recorded = events.filter((event) => event.type === types[0]);
    const observed = events.filter((event) => event.type === types[1]);
    return {
      recorded,
      observed,
      // An adapter Lervo reads transcripts for, or a session that already has an observation.
      observable:
        observed.length > 0 ||
        recorded.some((event) => knowledgeObservable(String(payload(event).adapter))),
    };
  } finally {
    await store.close();
  }
}
