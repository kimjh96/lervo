// The room lines the `Stop` gate leaves for a conversation's lead (ADR-0696 part 1): a turn that
// ended with work its agent could still do, and a turn whose gate could not check. The hook
// records each as a notice; the session's finished turn shows it here, once.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import type { CommitmentNotice } from "./commitment-notices.js";

/** Takes the notices of an agent's session in a conversation, so each is shown once. */
export type TakeCommitmentNotices = (
  agentId: string,
  workspaceId: string | null,
) => Promise<readonly CommitmentNotice[]>;

/** The room line of each notice; it names the agent and its commitments' item IDs, never text. */
export function commitmentLines(
  notices: readonly CommitmentNotice[],
  agent: string,
  line: (code: string, parameters: Record<string, string | number>) => HostedDecodedEvent,
): HostedDecodedEvent[] {
  return notices.map((notice) =>
    line(notice.code, {
      agent,
      count: notice.itemIds.length,
      items: notice.itemIds.join(", "),
      reason: notice.reason ?? "",
    }),
  );
}

/** The lines of notices still being read, as a turn's answer adds them; none when that fails. */
export function takenLines(
  notices: ReturnType<TakeCommitmentNotices>,
  agent: string,
  room: { notice: Parameters<typeof commitmentLines>[2] },
): Promise<{ events: ReturnType<typeof commitmentLines> }> {
  return notices.then(
    (taken) => ({
      events: commitmentLines(taken, agent, (code, parameters) => room.notice(code, parameters)),
    }),
    () => ({ events: [] }),
  );
}
