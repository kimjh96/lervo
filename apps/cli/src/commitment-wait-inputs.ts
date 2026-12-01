// What a commitment's wait is decided from (ADR-0696), read one way for every caller of the wait
// function: the `Stop` gate, event resume, and session start's wait labels. The resumed records,
// the reviews and comments observed on a wait's pull request, and the agents whose sessions record
// none of their own forge calls.
import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import {
  anchorKey,
  createAnchorChecker,
  reviewCommentsOn,
  type AgentMemoryEntry,
  type AgentMemoryWait,
  type Anchor,
} from "@lervo/repository-knowledge";
import {
  commitmentWaitChecks,
  createAnchorProbes,
  readAgentMemory,
  readPlanLedger,
  type CommitmentWaitCheck,
  type ObservedReviewComment,
  type ResumedCommitmentRecord,
} from "@lervo/repository-knowledge-runtime";

import { agentsRecordingNoCalls } from "./forge-observation-hook.js";
import { forgeObservationsPath, readForgeObservations } from "./forge-observations-file.js";
import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";

/** The anchor check's share of a hook's budget: each probe, and the whole call. */
export const WAIT_ANCHOR_PROBE_MS = 3_000;
export const WAIT_ANCHOR_CALL_MS = 4_000;
/** The most `agent.commitment.resumed` records one decision reads, newest first. */
const RESUMED_RECORDS = 1_000;

/** The `agent.commitment.resumed` records event resume wrote, newest first and bounded. */
export function resumedIn(project: ProjectStorage): ResumedCommitmentRecord[] {
  const events = project.events;
  const records =
    events.listNewestFirst?.({ types: ["agent.commitment.resumed"], limit: RESUMED_RECORDS }) ??
    events
      .list({ types: ["agent.commitment.resumed"] })
      .slice(-RESUMED_RECORDS)
      .reverse();
  return records.flatMap((record) => {
    const payload = record.payload as Partial<Record<keyof ResumedCommitmentRecord, unknown>>;
    return typeof payload.itemId === "string" &&
      typeof payload.event === "string" &&
      typeof payload.occurredAt === "string" &&
      (payload.fromAgentId === null || typeof payload.fromAgentId === "string")
      ? [payload as ResumedCommitmentRecord]
      : [];
  });
}

export interface CommitmentWaitInputs {
  readonly resumed: readonly ResumedCommitmentRecord[];
  /** Agents whose sessions record none of their own forge calls, Codex holders today. */
  readonly unrecordedAgents: ReadonlySet<string>;
  /** Null when the host's forge observations could not be read. */
  readonly comments: (wait: AgentMemoryWait) => readonly ObservedReviewComment[] | null;
}

/** The inputs beside the anchor check's states and the subject histories. */
export async function commitmentWaitInputs(input: {
  readonly project: ProjectStorage;
  /** The agents whose memory the decisions read, so their providers are known. */
  readonly agents: Iterable<string>;
  readonly now: Date;
  readonly environment?: NodeJS.ProcessEnv;
}): Promise<CommitmentWaitInputs> {
  const environment = input.environment ?? process.env;
  const log = await readForgeObservations(forgeObservationsPath(environment));
  return {
    resumed: resumedIn(input.project),
    unrecordedAgents: await agentsRecordingNoCalls(
      input.agents,
      hostedLaunchRecordsPath(environment),
      input.now,
    ),
    comments: (wait) =>
      log === null
        ? null
        : wait.anchor?.kind === "pull_request"
          ? reviewCommentsOn(log, wait.anchor)
          : [],
  };
}

/**
 * Session start's wait labels for an agent's entries: the wait function's outcome for each
 * waiting commitment, from one anchor check over what they wait on and the same inputs the gate
 * passes. Undefined when none of the entries waits, so no forge request is made.
 */
export async function sessionWaitChecks(input: {
  readonly storage: KnowledgeStoreStorage;
  readonly evidenceRoot: string;
  readonly executionRoot: string;
  readonly openProject: (root: string) => Promise<ProjectStorage>;
  readonly entries: readonly { readonly entry: AgentMemoryEntry }[];
  readonly now: Date;
  readonly environment?: NodeJS.ProcessEnv;
  /** Reads every agent's memory; the store's own reader unless a test stands in for it. */
  readonly readMemory?: typeof readAgentMemory;
}): Promise<
  ((stored: { itemId: string; entry: AgentMemoryEntry }) => CommitmentWaitCheck) | undefined
> {
  const anchors = new Map<string, Anchor>();
  for (const { entry } of input.entries) {
    const anchor = entry.kind === "commitment" ? (entry.waitsOn?.anchor ?? null) : null;
    if (anchor !== null) anchors.set(anchorKey(anchor), anchor);
  }
  if (!input.entries.some(({ entry }) => entry.kind === "commitment" && entry.waitsOn != null))
    return undefined;
  // A memory item that does not read could be a giver's hand-off: the holder chain cannot be
  // trusted, so every wait is named unchecked, as the gate does.
  const { entries: all, unreadable } = await (input.readMemory ?? readAgentMemory)(
    input.storage,
    null,
  );
  if (unreadable.length > 0) return () => ({ unchecked: "store_unreadable" });
  const project = await input.openProject(input.evidenceRoot);
  try {
    const states = await createAnchorChecker({
      probes: createAnchorProbes({
        repositoryRoot: input.executionRoot,
        readPlanLedger: () => readPlanLedger(project),
      }),
      probeLimitMs: WAIT_ANCHOR_PROBE_MS,
      callLimitMs: WAIT_ANCHOR_CALL_MS,
    })([...anchors.values()]);
    const inputs = await commitmentWaitInputs({
      project,
      agents: all.map(({ entry }) => entry.agentId),
      now: input.now,
      ...(input.environment === undefined ? {} : { environment: input.environment }),
    });
    return await commitmentWaitChecks({
      storage: input.storage,
      all,
      anchorStates: new Map(states.map((state) => [anchorKey(state.anchor), state])),
      ...inputs,
      now: input.now,
    });
  } finally {
    await project.close();
  }
}
