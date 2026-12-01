// The `Stop` gate on an agent's commitments (ADR-0696 part 1). An agent session's `Stop` is
// refused while the agent holds work it can do now, at most three times in one turn; the fourth
// ends the turn and records `agent.commitment.unfinished`. A gate that could not read the store
// ends the turn and records `agent.commitment.gate_unchecked`, never a silent pass. Events are
// recorded only after the anchor check confirmed what the gate decides on.
import {
  openKnowledgeStoreStorage,
  openProjectStorage,
  type KnowledgeStoreStorage,
  type ProjectStorage,
} from "@lervo/project-storage";
import {
  agentMemoryWaitLabel,
  createAnchorChecker,
  reviewCommentsOn,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  checkCommitmentGate,
  createAgentMemoryEvidenceCheck,
  createAnchorProbes,
  readAgentMemory,
  readPlanLedger,
  type CommitmentGateCheck,
  type GateCommitment,
  type ResumedCommitmentRecord,
  type UncheckedWait,
} from "@lervo/repository-knowledge-runtime";

import {
  recordCommitmentGateEvent,
  recordPendingCommitmentGateEvents,
  type CommitmentGateEvent,
} from "./agent-commitment-events.js";
import {
  readCommitmentGateState,
  refusalsInTurn,
  writeCommitmentGateState,
  type CommitmentGateState,
} from "./commitment-gate-state.js";
import {
  commitmentNoticesPath,
  recordCommitmentNotice,
  type CommitmentNotice,
} from "./commitment-notices.js";
import { agentsRecordingNoCalls } from "./forge-observation-hook.js";
import { forgeObservationsPath, readForgeObservations } from "./forge-observations-file.js";
import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { providerSessionDigest } from "./hosted-session-events.js";
import { lookUpSessionAgent, type SessionAgentLookup } from "./session-agent.js";

/** Refusals in one turn; the next `Stop` ends it (ADR-0696, "Bound"). */
export const COMMITMENT_REFUSAL_LIMIT = 3;
/** The anchor check's share of the `Stop` hook's budget, after the reconciliation's. */
const ANCHOR_CALL_MS = 4_000;
const ANCHOR_PROBE_MS = 3_000;
/** The most `agent.commitment.resumed` records one gate reads, newest first. */
const RESUMED_RECORDS = 1_000;

export interface CommitmentGateAnswer {
  /** The refusal the provider gives the model, or null to let the turn end. */
  readonly blockReason: string | null;
  /** What an allowed `Stop` shows: unchecked waits, an unfinished turn, or an unchecked gate. */
  readonly systemMessage: string | null;
}

const PASS: CommitmentGateAnswer = { blockReason: null, systemMessage: null };

/** What the gate reads and writes, so a test can stand in for the store, forge, and files. */
export interface CommitmentGatePorts {
  /** The agent the session runs as, from its launch record; null for a session without one. */
  sessionAgent(
    provider: TerminalIntegrationProvider,
    providerSessionId: string,
  ): Promise<SessionAgentLookup>;
  openStore(root: string): Promise<KnowledgeStoreStorage>;
  /** Checks the gate against the store, given the project's events and plan ledger. */
  check(
    storage: KnowledgeStoreStorage,
    project: ProjectStorage,
    input: { root: string; executionRoot: string; agentId: string; now: Date },
  ): Promise<CommitmentGateCheck>;
  openProject(root: string): Promise<ProjectStorage>;
  readState(root: string, providerSessionId: string): Promise<CommitmentGateState>;
  writeState(root: string, providerSessionId: string, state: CommitmentGateState): Promise<void>;
  recordEvent(
    root: string,
    event: CommitmentGateEvent,
  ): Promise<"recorded" | "inactive" | "pending" | "unavailable">;
  /** Records the events an earlier gate kept in its marker. */
  recordPending(root: string): Promise<void>;
  recordNotice(notice: Omit<CommitmentNotice, "noticeId" | "at">): Promise<void>;
}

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

export function defaultCommitmentGatePorts(
  environment: NodeJS.ProcessEnv = process.env,
): CommitmentGatePorts {
  return {
    openStore: (root) => openKnowledgeStoreStorage(root),
    openProject: (root) => openProjectStorage(root),
    check: async (storage, project, input) => {
      const readLedger = () => readPlanLedger(project);
      const observations = await readForgeObservations(forgeObservationsPath(environment));
      const agents = await readAgentMemory(storage, null).then(
        ({ entries }) => entries.map(({ entry }) => entry.agentId),
        () => [],
      );
      const unrecordedAgents = await agentsRecordingNoCalls(
        agents,
        hostedLaunchRecordsPath(environment),
      );
      return checkCommitmentGate({
        storage,
        agentId: input.agentId,
        checkAnchors: createAnchorChecker({
          probes: createAnchorProbes({
            repositoryRoot: input.executionRoot,
            readPlanLedger: readLedger,
          }),
          probeLimitMs: ANCHOR_PROBE_MS,
          callLimitMs: ANCHOR_CALL_MS,
        }),
        checkEvidence: createAgentMemoryEvidenceCheck({
          repositoryRoot: input.executionRoot,
          readPlanLedger: readLedger,
        }),
        resumed: resumedIn(project),
        unrecordedAgents,
        // ADR-0696 part 2: every review and comment observed on the wait's pull request.
        comments: (wait) =>
          observations === null
            ? null
            : wait.anchor?.kind === "pull_request"
              ? reviewCommentsOn(observations, wait.anchor, input.now)
              : [],
        now: input.now,
      });
    },
    sessionAgent: (provider, providerSessionId) =>
      lookUpSessionAgent(provider, providerSessionId, environment),
    readState: readCommitmentGateState,
    writeState: writeCommitmentGateState,
    recordEvent: recordCommitmentGateEvent,
    recordPending: recordPendingCommitmentGateEvents,
    recordNotice: (notice) => recordCommitmentNotice(commitmentNoticesPath(environment), notice),
  };
}

const ENDINGS = [
  "Finish each one, or record why it cannot finish now:",
  "- lervo agent commitment done <item> --evidence <ref>",
  "- lervo agent commitment wait <item> --on <event> --anchor <ref>, or --on room_answered --from <agent-id>",
  "- lervo agent commitment hand <item> --to <agent-id>",
  "Acknowledging a commitment, restating it, or saying it will be done later does not end the turn.",
];

const named = (commitment: GateCommitment) => `- ${commitment.subject} (${commitment.itemId})`;

function uncheckedLines(unchecked: readonly UncheckedWait[]): string[] {
  return unchecked.map(
    (wait) =>
      `- ${wait.subject} (${wait.itemId}): ${agentMemoryWaitLabel(wait.wait)}, not checked (${wait.reason})`,
  );
}

function refusalReason(
  refusal: number,
  actionable: readonly GateCommitment[],
  closed: readonly string[],
): string {
  return [
    `Lervo refused to end this turn (${refusal} of ${COMMITMENT_REFUSAL_LIMIT}): you hold commitments you can act on now.`,
    ...actionable.map(named),
    ...(closed.length === 0
      ? []
      : [`Closed as results, their condition already met: ${closed.join(", ")}.`]),
    ...ENDINGS,
  ].join("\n");
}

const uncheckedMessage = (lines: readonly string[]) =>
  lines.length === 0
    ? null
    : ["Lervo could not check what these commitments wait on:", ...lines].join("\n");

/** What the answer adds when a gate event waits in the marker instead of the store. */
function recordNote(outcome: Awaited<ReturnType<CommitmentGatePorts["recordEvent"]>>): string[] {
  return outcome === "pending"
    ? ["Lervo could not record this in the event store yet; the next gate records it."]
    : outcome === "unavailable"
      ? ["Lervo could not record this in the event store or keep it to record later."]
      : [];
}

/**
 * A session whose launch record cannot be read: the gate cannot tell whose commitments to check.
 * It records `gate_unchecked` for the repository, with no agent, which the operating attention
 * report shows the owner and the agents' health lines, and tells the session's agent.
 */
async function launchRecordsUnreadable(
  input: { root: string; now: Date },
  providerSessionDigest: string,
  ports: CommitmentGatePorts,
): Promise<CommitmentGateAnswer> {
  const recorded = await ports.recordEvent(input.root, {
    type: "agent.commitment.gate_unchecked",
    payload: {
      agentId: null,
      providerSessionDigest,
      reason: "launch_records_unreadable",
      occurredAt: input.now.toISOString(),
    },
  });
  return {
    blockReason: null,
    systemMessage: [
      "Lervo could not read the hosted launch records, so it could not tell which agent's commitments to check; this turn ends unchecked, and the owner's attention report names it (launch_records_unreadable).",
      ...recordNote(recorded),
    ].join("\n"),
  };
}

/**
 * The gate at an agent session's `Stop`. The agent comes from the session's launch record, never
 * from the environment: a served `Stop` runs with the context server's. A session without one,
 * such as the owner's own terminal, is never gated. Refusals count per session and provider turn,
 * never from `stop_hook_active`, which not every provider sends; the next prompt resets them.
 */
export async function gateCommitmentsAtStop(
  input: {
    root: string;
    executionRoot: string;
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    /** The provider's turn ID, when its `Stop` names one. */
    providerTurnId: string | null;
    environment: NodeJS.ProcessEnv;
    now: Date;
  },
  ports: CommitmentGatePorts = defaultCommitmentGatePorts(input.environment),
): Promise<CommitmentGateAnswer> {
  const digest = providerSessionDigest(input.provider, input.providerSessionId);
  const lookup = await ports
    .sessionAgent(input.provider, input.providerSessionId)
    .catch((): SessionAgentLookup => ({ status: "unreadable" }));
  if (lookup.status === "none") return PASS;
  await ports.recordPending(input.root).catch(() => undefined);
  // The session may be an agent's, but no record says whose: never a silent pass.
  if (lookup.status === "unreadable") return launchRecordsUnreadable(input, digest, ports);
  const { agentId, conversationId: workspaceId } = lookup.agent;
  const base = { agentId, providerSessionDigest: digest, occurredAt: input.now.toISOString() };
  const unchecked = async (reason: "store_unreadable" | "gate_state_unavailable") => {
    const recorded = await ports.recordEvent(input.root, {
      type: "agent.commitment.gate_unchecked",
      payload: { ...base, reason },
    });
    await ports
      .recordNotice({
        agentId,
        workspaceId,
        code: "commitment_gate_unchecked",
        itemIds: [],
        reason,
      })
      .catch(() => undefined);
    return {
      blockReason: null,
      systemMessage: [
        `Lervo could not check your commitments (${reason}), so this turn ends unchecked; your conversation's lead sees it.`,
        ...recordNote(recorded),
      ].join("\n"),
    };
  };
  const check = await runCheck(input, agentId, ports);
  if (check.status === "off") return PASS;
  if (check.status === "unreadable") return unchecked("store_unreadable");
  const carry = uncheckedLines(check.unchecked);
  const allowed = async (message: string | null): Promise<CommitmentGateAnswer> => {
    // The next prompt carries the unchecked waits too: a long session may see no session start.
    if (carry.length > 0)
      await ports
        .writeState(input.root, input.providerSessionId, {
          refusals: 0,
          turnId: input.providerTurnId,
          carry,
        })
        .catch(() => undefined);
    const parts = [message, uncheckedMessage(carry)].filter((part) => part !== null);
    return { blockReason: null, systemMessage: parts.length === 0 ? null : parts.join("\n") };
  };
  if (check.actionable.length === 0) return allowed(null);
  const itemIds = check.actionable.map((commitment) => commitment.itemId);
  let refusals: number;
  try {
    refusals = refusalsInTurn(
      await ports.readState(input.root, input.providerSessionId),
      input.providerTurnId,
    );
  } catch {
    return unchecked("gate_state_unavailable");
  }
  if (refusals >= COMMITMENT_REFUSAL_LIMIT) {
    const recorded = await ports.recordEvent(input.root, {
      type: "agent.commitment.unfinished",
      payload: { ...base, itemIds },
    });
    await ports
      .recordNotice({ agentId, workspaceId, code: "commitment_unfinished", itemIds, reason: null })
      .catch(() => undefined);
    return allowed(
      [
        `Lervo let this turn end after ${COMMITMENT_REFUSAL_LIMIT} refusals; you still hold commitments you can act on now, and your conversation's lead sees it:`,
        ...check.actionable.map(named),
        ...recordNote(recorded),
      ].join("\n"),
    );
  }
  const refusal = refusals + 1;
  try {
    await ports.writeState(input.root, input.providerSessionId, {
      refusals: refusal,
      turnId: input.providerTurnId,
      carry: [],
    });
  } catch {
    // Without its count the gate could refuse forever: the turn ends, unchecked and visible.
    return unchecked("gate_state_unavailable");
  }
  const recorded = await ports.recordEvent(input.root, {
    type: "agent.commitment.gated",
    payload: { ...base, itemIds, refusal },
  });
  return {
    blockReason: [
      refusalReason(refusal, check.actionable, check.closed),
      ...recordNote(recorded),
    ].join("\n"),
    systemMessage: null,
  };
}

/** The gate's check; a store or project that cannot be opened or read is `unreadable`. */
async function runCheck(
  input: { root: string; executionRoot: string; now: Date },
  agentId: string,
  ports: CommitmentGatePorts,
): Promise<CommitmentGateCheck> {
  let storage: KnowledgeStoreStorage | undefined;
  let project: ProjectStorage | undefined;
  try {
    storage = await ports.openStore(input.root);
    project = await ports.openProject(input.root);
    return await ports.check(storage, project, { ...input, agentId });
  } catch {
    return { status: "unreadable" };
  } finally {
    await project?.close().catch(() => undefined);
    await storage?.close().catch(() => undefined);
  }
}
