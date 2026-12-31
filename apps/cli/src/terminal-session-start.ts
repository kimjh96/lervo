import { randomUUID } from "node:crypto";

import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { terminalTranscriptPosition } from "@lervo/repository-knowledge-runtime";

import { TERMINAL_AGENTS_POINTER } from "./terminal-compact-format.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { prepareTerminalBaseParts } from "./terminal-degraded-context.js";
import { terminalStartFailure, type TerminalStartFailure } from "./terminal-start-failures.js";
import { sessionStartKnowledge } from "./terminal-session-knowledge.js";
import type { ParsedSessionStartInput } from "./terminal-hook-contract.js";
import { writeTerminalContextEpoch, type TerminalEpochCause } from "./terminal-context-epoch.js";

export type { TerminalEpochCause } from "./terminal-context-epoch.js";

const CAUSE_LABELS: Record<TerminalEpochCause, string> = {
  startup: "session start",
  resume: "session resume",
  clear: "context clear",
  compact: "context compaction",
  fork: "session start with an earlier session's context",
};

/**
 * The per-turn bookkeeping instruction differs for worker workspaces and arrives with every prompt,
 * so the base, which reads no workspace binding, leaves it out.
 */
const BOOKKEEPING_LINE = "If this turn changes repository-authored bytes";

/** The base lines a start prints: all but the bookkeeping instruction. */
export const withoutBookkeeping = (lines: readonly string[]): string[] =>
  lines.filter((line) => !line.startsWith(BOOKKEEPING_LINE));

export interface TerminalSessionStart {
  /** The repository pointer and the line that names the epoch; null when the base was not read. */
  readonly epoch: string | null;
  /** The publication policy and the workstream headline, a line each. */
  readonly repository: readonly string[];
  /** The knowledge delivered at this start, bounded by its own budget; null when there is none. */
  readonly knowledge: string | null;
  /** The parts of the base this start could not bring; the knowledge names its own failure. */
  readonly failures: readonly TerminalStartFailure[];
}

type StartedBase = Omit<TerminalSessionStart, "knowledge">;

/**
 * The base block for a provider `SessionStart` (ADR-0562 section 4): the repository pointer, the
 * publication policy, and the workstream headline, from independent local reads with no repository
 * snapshot, and the knowledge version with the `required` rules every action needs (ADR-0687).
 * Every other owner rule reaches the session before the read or action it covers. A compaction or
 * clear starts a new epoch, so the model gets the base back after it lost the earlier turns. The
 * block names its epoch id, so its transcript record can be found later.
 *
 * The base and the knowledge fail apart. Knowledge is recorded as delivered before the answer is
 * printed, so nothing that happens to the base may take it out of the answer, and the start ends
 * only when both have. The caller has started the epoch. Every part is whole; the start's answer
 * fits them within the provider's limit (ADR-0919).
 */
export async function prepareTerminalSessionStart(
  input: SessionStartRequest,
): Promise<TerminalSessionStart> {
  const [block, knowledge] = await Promise.all([
    withinTerminalDeadline(input.deadline, "session_start", () => readBase(input)).catch(
      (error: unknown): StartedBase => ({
        epoch: null,
        repository: [],
        failures: [terminalStartFailure("base", error)],
      }),
    ),
    sessionStartKnowledge({
      evidenceRoot: input.root,
      executionRoot: input.executionRoot ?? input.root,
      provider: input.provider,
      session: input.session,
      agentId: input.agentId ?? null,
      conversationId: input.conversationId ?? null,
      characterLimit: input.knowledgeCharacterLimit,
      deadline: input.deadline,
      now: input.now,
    }),
  ]);
  return { ...block, knowledge };
}

interface SessionStartRequest {
  root: string;
  /** The checkout the session runs in; its branch selects the workstream. Defaults to `root`. */
  executionRoot?: string;
  provider: TerminalIntegrationProvider;
  session: ParsedSessionStartInput;
  /** The Lervo agent the session runs as, or null for the owner's own terminal. */
  agentId?: string | null;
  /** The conversation the agent works in, whose memory ranks first (ADR-0693). */
  conversationId?: string | null;
  /** The room the start's answer has for knowledge (ADR-0919). */
  knowledgeCharacterLimit: number;
  /** Named in the base block, and the epoch `startTerminalEpoch` wrote. */
  epochId: string;
  deadline: number;
  now: Date;
}

/** The base lines a start prints, under the pointer and the line that names its epoch. */
async function readBase(input: SessionStartRequest): Promise<StartedBase> {
  const { lines, failures } = await prepareTerminalBaseParts(
    input.root,
    input.deadline,
    input.executionRoot ?? input.root,
  );
  const [pointer, ...rest] = withoutBookkeeping(lines);
  return {
    epoch: [
      pointer ?? TERMINAL_AGENTS_POINTER,
      `Lervo base context for this ${CAUSE_LABELS[input.session.source]} (epoch ${input.epochId}).`,
    ].join("\n\n"),
    repository: rest,
    failures,
  };
}

export const newTerminalEpochId = (): string =>
  `tepoch_${randomUUID().replaceAll("-", "").slice(0, 24)}`;

/**
 * Puts this start in the place of the session's earlier one, before anything else of it is read.
 * The epoch says which start the context began at, whatever that start then brings: the next call
 * finds what its part handlers printed by it (ADR-0719).
 */
export async function startTerminalEpoch(
  input: Pick<SessionStartRequest, "root" | "provider" | "session" | "epochId" | "now">,
): Promise<void> {
  const transcript = await terminalTranscriptPosition(input.provider, input.session.transcriptPath);
  await writeTerminalContextEpoch(input.root, input.session.providerSessionId, {
    schemaVersion: 3,
    epochId: input.epochId,
    provider: input.provider,
    cause: input.session.source,
    startedAt: input.now.toISOString(),
    transcriptOffset: transcript?.offset ?? 0,
  });
}
