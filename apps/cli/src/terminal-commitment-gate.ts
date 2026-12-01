// The `Stop` gate on an agent's commitments (ADR-0695 part 1). An agent session's `Stop` is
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
  type AgentMemoryWait,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  checkCommitmentGate,
  createAgentMemoryEvidenceCheck,
  createAnchorProbes,
  readPlanLedger,
  type CommitmentGateCheck,
  type GateCommitment,
  type UncheckedWait,
} from "@lervo/repository-knowledge-runtime";

import { recordCommitmentGateEvent, type CommitmentGateEvent } from "./agent-commitment-events.js";
import {
  readCommitmentGateState,
  writeCommitmentGateState,
  type CommitmentGateState,
} from "./commitment-gate-state.js";
import {
  commitmentNoticesPath,
  recordCommitmentNotice,
  type CommitmentNotice,
} from "./commitment-notices.js";
import { providerSessionDigest } from "./hosted-session-events.js";
import { knowledgeAgentId, knowledgeConversationId } from "./terminal-knowledge-hooks.js";

/** Refusals in one turn; the next `Stop` ends it (ADR-0695, "Bound"). */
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
  recordEvent(root: string, event: CommitmentGateEvent): Promise<unknown>;
  recordNotice(notice: Omit<CommitmentNotice, "noticeId" | "at">): Promise<void>;
}

/** When each commitment's last `agent.commitment.resumed` record says its awaited event came. */
function resumedIn(project: ProjectStorage): (itemId: string, wait: AgentMemoryWait) => boolean {
  const events = project.events;
  const records =
    events.listNewestFirst?.({ types: ["agent.commitment.resumed"], limit: RESUMED_RECORDS }) ??
    events.list({ types: ["agent.commitment.resumed"] }).slice(-RESUMED_RECORDS);
  const latest = new Map<string, number>();
  for (const record of records) {
    const payload = record.payload as { itemId?: unknown; occurredAt?: unknown };
    if (typeof payload.itemId !== "string" || typeof payload.occurredAt !== "string") continue;
    const at = Date.parse(payload.occurredAt);
    if (at > (latest.get(payload.itemId) ?? -Infinity)) latest.set(payload.itemId, at);
  }
  return (itemId, wait) => (latest.get(itemId) ?? -Infinity) > Date.parse(wait.since);
}

export function defaultCommitmentGatePorts(
  environment: NodeJS.ProcessEnv = process.env,
): CommitmentGatePorts {
  return {
    openStore: (root) => openKnowledgeStoreStorage(root),
    openProject: (root) => openProjectStorage(root),
    check: (storage, project, input) => {
      const readLedger = () => readPlanLedger(project);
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
        now: input.now,
      });
    },
    readState: readCommitmentGateState,
    writeState: writeCommitmentGateState,
    recordEvent: recordCommitmentGateEvent,
    recordNotice: (notice) => recordCommitmentNotice(commitmentNoticesPath(environment), notice),
  };
}

const ENDINGS = [
  "Finish each one, or record why it cannot finish now:",
  "- lervo agent commitment done <item> --evidence <ref>",
  "- lervo agent commitment wait <item> --on <event> --anchor <ref|agent-id>",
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

/**
 * The gate at an agent session's `Stop`. `stopHookActive` is the provider's sign that this `Stop`
 * follows one that blocked in the same turn; the turn's first `Stop` counts refusals from zero.
 * The owner's own terminal, with no agent identity, is never gated.
 */
export async function gateCommitmentsAtStop(
  input: {
    root: string;
    executionRoot: string;
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    stopHookActive: boolean;
    environment: NodeJS.ProcessEnv;
    now: Date;
  },
  ports: CommitmentGatePorts = defaultCommitmentGatePorts(input.environment),
): Promise<CommitmentGateAnswer> {
  const agentId = knowledgeAgentId(input.environment);
  if (agentId === null) return PASS;
  const base = {
    agentId,
    providerSessionDigest: providerSessionDigest(input.provider, input.providerSessionId),
    occurredAt: input.now.toISOString(),
  };
  const workspaceId = knowledgeConversationId(input.environment);
  const unchecked = async (reason: "store_unreadable" | "gate_state_unavailable") => {
    await ports.recordEvent(input.root, {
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
      systemMessage: `Lervo could not check your commitments (${reason}), so this turn ends unchecked; your conversation's lead sees it.`,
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
        .writeState(input.root, input.providerSessionId, { refusals: 0, carry })
        .catch(() => undefined);
    const parts = [message, uncheckedMessage(carry)].filter((part) => part !== null);
    return { blockReason: null, systemMessage: parts.length === 0 ? null : parts.join("\n") };
  };
  if (check.actionable.length === 0) return allowed(null);
  const itemIds = check.actionable.map((commitment) => commitment.itemId);
  let refusals: number;
  try {
    refusals = input.stopHookActive
      ? (await ports.readState(input.root, input.providerSessionId)).refusals
      : 0;
  } catch {
    return unchecked("gate_state_unavailable");
  }
  if (refusals >= COMMITMENT_REFUSAL_LIMIT) {
    await ports.recordEvent(input.root, {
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
      ].join("\n"),
    );
  }
  const refusal = refusals + 1;
  try {
    await ports.writeState(input.root, input.providerSessionId, { refusals: refusal, carry: [] });
  } catch {
    // Without its count the gate could refuse forever: the turn ends, unchecked and visible.
    return unchecked("gate_state_unavailable");
  }
  await ports.recordEvent(input.root, {
    type: "agent.commitment.gated",
    payload: { ...base, itemIds, refusal },
  });
  return {
    blockReason: refusalReason(refusal, check.actionable, check.closed),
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
