// ADR-1168: whether a session that takes over from another starts with the context that one ended
// with, and what is said when it does not.
import {
  hasSessionRecords,
  type HostedConversationMode,
  type HostedLaunchIntent,
  type HostedSessionAdapter,
} from "@lervo/adapter-contract";
import { messageText } from "@lervo/message-catalog";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import {
  hostedLaunchRecordsPath,
  isHostedLaunchRecord,
  readHostedLaunchFile,
} from "./hosted-launch-records.js";
import type { ParsedSessionStartInput } from "./terminal-hook-contract.js";
import type { TerminalStartFailure } from "./terminal-start-failures.js";

/** Why a new session starts without the context of the session it continues. */
export const CONTEXT_NOT_CARRIED = {
  /** The provider starts no session from another's context. */
  unsupported: "context_carry_unsupported",
  /** The conversation runs in the provider's terminal interface, where Lervo carries none. */
  terminal: "context_carry_terminal_conversation",
  /** The provider keeps no record of the earlier session any more. */
  gone: "context_carry_record_gone",
  unreadable: "context_carry_record_unreadable",
  /** The earlier record holds no compaction near its end, so all of it would be copied. */
  uncompacted: "context_carry_no_recent_compaction",
  /** Lervo asked the provider to carry it, and the provider started an empty session. */
  startedEmpty: "context_carry_started_empty",
} as const;

export type ContextNotCarried = (typeof CONTEXT_NOT_CARRIED)[keyof typeof CONTEXT_NOT_CARRIED];

/** What the core's log says first when a session starts without that context. */
const EARLIER_CONTEXT_NOT_CARRIED = "earlier_context_not_carried";

/** What a launch record says of the earlier session's context: carried, or why not. */
export const CONTEXT_CARRIED = "carried";
export type ContextCarry = typeof CONTEXT_CARRIED | ContextNotCarried;

/** Whether a session in `mode` can start with the context `from` ended with, or why not. */
export async function contextCarry(
  adapter: HostedSessionAdapter,
  from: { readonly sessionId: string; readonly workingDirectory: string },
  mode: HostedConversationMode,
): Promise<ContextCarry> {
  if (
    !adapter.capabilities.continuesContext ||
    !hasSessionRecords(adapter) ||
    adapter.contextCarriable === undefined
  )
    return CONTEXT_NOT_CARRIED.unsupported;
  if (mode !== "native") return CONTEXT_NOT_CARRIED.terminal;
  try {
    if ((await adapter.sessionRecordBytes(from)) === null) return CONTEXT_NOT_CARRIED.gone;
    return (await adapter.contextCarriable(from))
      ? CONTEXT_CARRIED
      : CONTEXT_NOT_CARRIED.uncompacted;
  } catch {
    return CONTEXT_NOT_CARRIED.unreadable;
  }
}

/** How a session that does not resume starts: with the context of `continues`, or empty. */
export function newSessionStart(
  plan: { readonly continues: string | undefined; readonly context?: ContextCarry },
  instruction?: string,
): HostedLaunchIntent["start"] {
  const first = instruction === undefined ? {} : { instruction };
  return plan.context === CONTEXT_CARRIED && plan.continues !== undefined
    ? { kind: "continue", from: plan.continues, ...first }
    : { kind: "new", ...first };
}

/** Says on the core's log why a session that continues another starts without its context. */
export function reportContextNotCarried(
  sessionId: string,
  context: ContextCarry | undefined,
  warn: (line: string) => void = (line) => process.stderr.write(line),
): void {
  if (context !== undefined && context !== CONTEXT_CARRIED)
    warn(
      `${EARLIER_CONTEXT_NOT_CARRIED} (${context}): ${messageText("session.earlierContextNotCarried", { session: sessionId })}\n`,
    );
}

/**
 * What a session's start says when the session continues another and began without its context;
 * null when it began with it or continues none. Launch records that do not read say nothing here:
 * the start then fails to find its agent and says so.
 */
export async function earlierContextFailure(
  provider: TerminalIntegrationProvider,
  input: Pick<ParsedSessionStartInput, "providerSessionId" | "source">,
  environment: NodeJS.ProcessEnv,
): Promise<TerminalStartFailure | null> {
  if (input.source !== "startup") return null;
  const file = await readHostedLaunchFile(hostedLaunchRecordsPath(environment));
  if (file.status !== "read") return null;
  const context = file.entries
    .filter(isHostedLaunchRecord)
    .findLast(
      (record) => record.sessionId === input.providerSessionId && record.provider === provider,
    )?.context;
  if (context === undefined) return null;
  return {
    part: "earlier_context",
    code: context === CONTEXT_CARRIED ? CONTEXT_NOT_CARRIED.startedEmpty : context,
  };
}
