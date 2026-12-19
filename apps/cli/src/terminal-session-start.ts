import { randomUUID } from "node:crypto";

import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { terminalTranscriptPosition } from "@lervo/repository-knowledge-runtime";

import { TERMINAL_AGENTS_POINTER } from "./terminal-compact-format.js";
import { capContextBytes, MAXIMUM_COMPACT_CONTEXT_BYTES } from "./terminal-context-budget.js";
import { prepareTerminalBaseParts } from "./terminal-degraded-context.js";
import { sessionStartKnowledge } from "./terminal-turn-start-knowledge.js";
import type { ParsedSessionStartInput } from "./terminal-hook-contract.js";
import {
  removeTerminalContextEpoch,
  writeTerminalContextEpoch,
  type TerminalEpochCause,
} from "./terminal-context-epoch.js";

export type { TerminalEpochCause } from "./terminal-context-epoch.js";

const CAUSE_LABELS: Record<TerminalEpochCause, string> = {
  startup: "session start",
  resume: "session resume",
  clear: "context clear",
  compact: "context compaction",
};

/** The base keeps at least this much beside a knowledge block written in a wide script. */
const MINIMUM_BASE_BYTES = 1024;
/**
 * The per-turn bookkeeping instruction differs for worker workspaces and arrives with every prompt,
 * so the base, which reads no workspace binding, leaves it out.
 */
const BOOKKEEPING_LINE = "If this turn changes repository-authored bytes";

/**
 * The base block for a provider `SessionStart` (ADR-0562 section 4): the repository pointer, the
 * publication policy, the knowledge version with the `required` rules every action needs
 * (ADR-0687), and the workstream headline, from independent local reads with no repository
 * snapshot. Every other owner rule reaches the session before the read or action it covers. A compaction or clear starts a new epoch, so the model gets
 * the base back after it lost the earlier turns. The block names its epoch id, so its transcript
 * record can be found later; a failed epoch write still answers with the base block.
 */
export async function prepareTerminalSessionStart(input: {
  root: string;
  /** The checkout the session runs in; its branch selects the workstream. Defaults to `root`. */
  executionRoot?: string;
  provider: TerminalIntegrationProvider;
  session: ParsedSessionStartInput;
  /** The Lervo agent the session runs as, or null for the owner's own terminal. */
  agentId?: string | null;
  /** The conversation the agent works in, whose memory ranks first (ADR-0693). */
  conversationId?: string | null;
  deadline: number;
  now: Date;
}): Promise<string> {
  // The old epoch goes first: a start that fails later must leave full delivery.
  await removeTerminalContextEpoch(
    input.root,
    input.provider,
    input.session.providerSessionId,
  ).catch(() => undefined);
  const transcript = await terminalTranscriptPosition(input.provider, input.session.transcriptPath);
  const epochId = `tepoch_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
  const [{ lines }, knowledge] = await Promise.all([
    prepareTerminalBaseParts(input.root, input.deadline, input.executionRoot ?? input.root),
    sessionStartKnowledge({
      evidenceRoot: input.root,
      executionRoot: input.executionRoot ?? input.root,
      provider: input.provider,
      session: input.session,
      agentId: input.agentId ?? null,
      conversationId: input.conversationId ?? null,
      deadline: input.deadline,
      now: input.now,
    }),
  ]);
  const [pointer, ...rest] = lines.filter((line) => !line.startsWith(BOOKKEEPING_LINE));
  const base = capContextBytes(
    [
      pointer ?? TERMINAL_AGENTS_POINTER,
      `Lervo base context for this ${CAUSE_LABELS[input.session.source]} (epoch ${epochId}).`,
      ...rest,
    ].join("\n\n"),
    Math.max(
      MINIMUM_BASE_BYTES,
      MAXIMUM_COMPACT_CONTEXT_BYTES - (knowledge === null ? 0 : Buffer.byteLength(knowledge) + 2),
    ),
  );
  await writeTerminalContextEpoch(input.root, input.session.providerSessionId, {
    schemaVersion: 3,
    epochId,
    provider: input.provider,
    cause: input.session.source,
    startedAt: input.now.toISOString(),
    transcriptOffset: transcript?.offset ?? 0,
  }).catch(() => undefined);
  // The knowledge block is whole or absent: its own budget already bounds it.
  return knowledge === null ? base : `${base}\n\n${knowledge}`;
}
