import { type SessionActivity, visibleStatus } from "../../workspaces/model";
import type { ConversationWindow } from "./window";

/** What the agent is doing at the live end, for the working line. */
export type Activity =
  | { readonly kind: "writing" }
  | { readonly kind: "tool"; readonly name: string }
  | { readonly kind: "thinking" }
  | { readonly kind: "waiting" }
  | { readonly kind: "compacting" }
  | {
      readonly kind: "retrying";
      readonly attempt: number;
      readonly maxAttempts?: number;
      readonly delayMs?: number;
    }
  | { readonly kind: "working" };

/**
 * The agent's current activity (Lervo ADE rooms, "The working line"). What the session reports
 * comes first, since the conversation's items cannot show it: thinking, waiting for the model's
 * reply, compacting, or retrying a request. Otherwise the newest item says it: a reply that streams
 * or a tool that runs. Otherwise the turn simply works. Before 2026-12-02 that last case read
 * "Thinking", which the agent may not have been doing.
 */
export function activityOf(
  window: Pick<ConversationWindow, "items">,
  session?: SessionActivity,
): Activity {
  if (session !== undefined && session.state !== "working") {
    if (session.state !== "retrying") return { kind: session.state };
    return {
      kind: "retrying",
      attempt: session.attempt,
      ...(session.maxAttempts === undefined ? {} : { maxAttempts: session.maxAttempts }),
      ...(session.delayMs === undefined ? {} : { delayMs: session.delayMs }),
    };
  }
  const last = window.items.at(-1);
  if (last?.kind === "agent_message" && last.state === "streaming") return { kind: "writing" };
  if (last?.kind === "tool_activity" && last.tool.status === "running")
    return { kind: "tool", name: last.tool.name };
  return { kind: "working" };
}

/**
 * Whether a session belongs on the working line: while it works, or while it compacts at rest.
 * The session host carries an activity on a resting session's status only for a compaction, and
 * the working line shows it, since nothing else does: the conversation shows no divider for one.
 * No other activity shows at rest, and a compaction at rest offers no stop.
 */
export const onWorkingLine = (
  status: Parameters<typeof visibleStatus>[0],
  session: SessionActivity | undefined,
): boolean => visibleStatus(status) === "working" || session?.state === "compacting";

/** A retry's wait shows once it is this long; a shorter one passes before it could be read. */
export const SHOWN_RETRY_WAIT_MS = 10_000;
