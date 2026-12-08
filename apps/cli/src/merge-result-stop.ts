// A turn that merged a pull request while a record it is for has no result commit is held once
// (ADR-0748). ADR-0737 section 4 closes a result, or calls its agent, when the result's commit
// lands; a result without a commit never does, and workers merged without giving one
// (pli_dd0467c9). Lervo calls no forge, so the merge is read from the turn's own tool calls through
// the provider adapter, as the turn judgment reads them (ADR-0738), and the agent, which saw the
// merge, names its commit. Tool output is never read: a merge the forge refused is asked too.
import type { KnowledgeDeliveryReading, KnowledgeToolCall } from "@lervo/adapter-contract";
import {
  mergedWithoutResult,
  recordIdsNamedIn,
  sha256,
  type TerminalIntegrationProvider,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import { readTurnTranscript } from "@lervo/repository-knowledge-runtime";

import { defaultNextStepsPorts, type NextStepsPorts } from "./next-steps-stop.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { knowledgeReading } from "./terminal-knowledge-reading.js";
import { openTurnJudgmentOffset, sessionOpenTerminalTurn } from "./terminal-open-turns.js";
import { turnPromptStart } from "./turn-prompt-start.js";

type MergeCall = Extract<KnowledgeToolCall, { kind: "action" }>;

/** What the turn did, as its transcript shows: its merges and the record IDs it wrote. */
export interface MergeTurn {
  readonly merges: readonly MergeCall[];
  /** Every text the turn wrote: its messages and its tool calls' inputs. */
  readonly texts: readonly string[];
}

export interface MergeResultTurnInput {
  readonly root: string;
  readonly provider: TerminalIntegrationProvider;
  readonly providerSessionId: string;
  readonly transcriptPath?: string;
  /** Where the turn's tool calls ran, against which their paths read. */
  readonly workingDirectory: string;
}

export interface MergeResultPorts extends NextStepsPorts {
  /** The turn's merges and texts; null when its stretch of the transcript cannot be read. */
  turn(input: MergeResultTurnInput): Promise<MergeTurn | null>;
}

/**
 * The merges and texts of a turn's transcript lines, through the provider's reading; null for a
 * provider whose turns Lervo cannot read.
 */
export function mergeTurnOf(
  reading: KnowledgeDeliveryReading | null,
  lines: readonly string[],
  workingDirectory: string,
): MergeTurn | null {
  if (reading?.turnMessages === undefined) return null;
  const merges: MergeCall[] = [];
  const texts: string[] = [];
  for (const entry of reading.turnMessages(lines)) {
    if (entry.kind === "text") {
      texts.push(entry.text);
      continue;
    }
    texts.push(JSON.stringify(entry.input ?? null));
    for (const call of reading.toolCalls(entry.toolName, entry.input, workingDirectory))
      if (call.kind === "action" && call.action === "merge") merges.push(call);
  }
  return { merges, texts };
}

/** The turn's stretch from where its prompt was recorded, as the turn judgment reads it. */
async function readMergeTurn(input: MergeResultTurnInput): Promise<MergeTurn | null> {
  const reading = knowledgeReading(input.provider);
  if (reading?.turnMessages === undefined) return null;
  const digest = sha256(`${input.provider}\0${input.providerSessionId}`);
  const marker = await sessionOpenTerminalTurn(input.root, digest, new Date());
  const path = input.transcriptPath ?? marker?.transcript?.path;
  if (path === undefined) return null;
  // A turn without a marker is read from the line of its prompt, as turn judgment names it.
  const start =
    marker === null
      ? await turnPromptStart(input.provider, path)
      : openTurnJudgmentOffset(marker, path);
  if (start === null || start === undefined) return null;
  const transcript = await readTurnTranscript(path, start);
  return transcript === null
    ? null
    : mergeTurnOf(reading, transcript.lines, input.workingDirectory);
}

export const defaultMergeResultPorts: MergeResultPorts = {
  ...defaultNextStepsPorts,
  turn: readMergeTurn,
};

/** The check reads the turn's transcript and the work ledger; past this it says it could not. */
export const MERGE_RESULT_CHECK_MS = 3_000;

export interface MergeResultInput extends MergeResultTurnInput {
  /** On the `performance.now()` clock. */
  readonly deadline: number;
}

function mergeName(merge: MergeCall): string {
  if (merge.pullRequest !== undefined) return `#${merge.pullRequest}`;
  if (merge.branch !== undefined) return `branch ${merge.branch}`;
  return "the current branch's pull request";
}

/** The reason the turn is held: the merges it ran and the records still without a commit. */
export function mergeResultMessage(
  merges: readonly MergeCall[],
  records: readonly WorkRecord[],
): string {
  const merged = [...new Set(merges.map(mergeName))].join(", ");
  const listed = records.map(({ itemId, title }) => `${itemId} ("${title}")`).join(", ");
  return [
    `Lervo kept this turn open once: it ran \`gh pr merge\` (${merged}) while you hold ${listed} with no result commit. A result without a commit never closes or calls anyone when its work lands (ADR-0737), so the record stays open.`,
    "If that merge landed the record's work, fetch and name the merge commit: `git fetch origin main`, then `lervo work done <item-id> --commit <merge commit> --branch main --learned <lesson>|none` once its done-when is met. If its done-when asks for more, such as an install, give that commit with the result when the rest is done. If the merge was refused, or landed other work, end.",
  ].join("\n");
}

/** A check that could not finish: said, never passed as checked (rule_71ba2fb3). */
export function uncheckedMergeResultMessage(code: string): string {
  return `Lervo could not check whether a pull request this turn merged left a record of yours without its result commit (${code}). If you merged one for a record you hold, give the merge commit: \`lervo work done <item-id> --commit <merge commit> --branch main\`; otherwise end.`;
}

async function check(input: MergeResultInput, ports: MergeResultPorts): Promise<string | null> {
  const found = await ports.sessionAgent(input.provider, input.providerSessionId);
  if (found.status === "unreadable") return uncheckedMergeResultMessage("session_agent_unreadable");
  // Only a conversation's agent holds work records; any other session is not asked.
  if (found.status === "none" || found.agent.conversationId === null) return null;
  const turn = await ports.turn(input);
  // A turn whose stretch cannot be read, or a provider whose turns Lervo cannot read, is not asked.
  if (turn === null || turn.merges.length === 0) return null;
  const ledger = await ports.ledger(input.root);
  if (ledger === null) return null;
  const agent = {
    kind: "agent" as const,
    agentId: found.agent.agentId,
    workspaceId: found.agent.conversationId,
  };
  const digest = sha256(`${input.provider}\0${input.providerSessionId}`);
  const records = mergedWithoutResult(ledger, {
    agent,
    turnItemId: ledger.sessions.get(digest)?.itemId ?? null,
    named: recordIdsNamedIn(turn.texts),
  });
  return records.length === 0 ? null : mergeResultMessage(turn.merges, records);
}

/**
 * The block reason of a turn's first `Stop` when it merged a pull request while a record it is for
 * has no result commit, or null. It never throws.
 */
export async function mergeResultAtStop(
  input: MergeResultInput,
  ports: MergeResultPorts = defaultMergeResultPorts,
): Promise<string | null> {
  try {
    return await withinTerminalDeadline(input.deadline, "merge_result_check", () =>
      check(input, ports),
    );
  } catch (error) {
    const code =
      (error as { code?: unknown }).code === "hook_deadline_exceeded"
        ? "merge_result_deadline"
        : "merge_result_unreadable";
    return uncheckedMergeResultMessage(code);
  }
}
