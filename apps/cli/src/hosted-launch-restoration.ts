// Takes back the records a damaged launch-record file still holds, and says what came back from it
// and what did not (ADR-0869).
import {
  conversationProfilesBeside,
  readHostedConversationProfiles,
} from "./hosted-conversation-profiles.js";
import { lostConversationsIn } from "./hosted-launch-losses.js";
import {
  isHostedLaunchRecord,
  leadsItsWorkspace,
  type HostedLaunchRecord,
} from "./hosted-launch-record.js";
import { NAMED_LOST_CONVERSATIONS, type HostedLaunchRestore } from "./hosted-launch-restores.js";
import { wholeObjectsIn } from "./hosted-launch-salvage.js";

/**
 * The whole records in the text of a file that does not read. What was lost beside them is unknown,
 * so each says its conversation may have had other members.
 */
export function restoredRecords(text: string): HostedLaunchRecord[] {
  return withoutLostSuccessors(wholeObjectsIn(text, isHostedLaunchRecord)).map((record) => ({
    ...record,
    membersForgotten: true,
  }));
}

/**
 * `records` with `continuedBy` dropped where no later session of the same agent there came back, the
 * one that took its place included. The mark would hide the last record the conversation, or the
 * agent's part in it, still has.
 */
function withoutLostSuccessors(records: readonly HostedLaunchRecord[]): HostedLaunchRecord[] {
  return records.map((record, index) => {
    const { continuedBy, ...own } = record;
    if (continuedBy === undefined) return record;
    const replaced = records
      .slice(index + 1)
      .some(
        (later) =>
          later.workspaceId === record.workspaceId &&
          later.agentId === record.agentId &&
          later.access === record.access &&
          later.room === record.room,
      );
    return replaced ? record : own;
  });
}

/** A file that did not read, once it is set aside, and the records taken back from it. */
export interface ReplacedFile {
  readonly keptPath: string;
  readonly text: string;
  readonly records: readonly HostedLaunchRecord[];
}

/** Whether every record of the text was taken back, as when only the file's size stopped a read. */
function allTakenBack({ text, records }: ReplacedFile): boolean {
  try {
    const whole = (JSON.parse(text) as { records?: unknown } | null)?.records;
    return Array.isArray(whole) && whole.length === records.length;
  } catch {
    return false;
  }
}

/**
 * What came back from a file and what did not. The titles are read now, because a later change to
 * any conversation's profile drops those of conversations without a record.
 */
export async function restoreOf(
  path: string,
  replaced: ReplacedFile,
): Promise<HostedLaunchRestore> {
  const leads = replaced.records.filter(leadsItsWorkspace);
  const lost = lostConversationsIn(
    replaced.text,
    new Set(leads.map(({ workspaceId }) => workspaceId)),
  );
  const profiles = await readHostedConversationProfiles(conversationProfilesBeside(path)).catch(
    () => null,
  );
  const open = leads.filter(({ retiredAt }) => retiredAt === undefined);
  return {
    restored: new Set(open.map(({ workspaceId }) => workspaceId)).size,
    maybeLost: lost.length,
    named: lost.slice(0, NAMED_LOST_CONVERSATIONS).map(({ workspaceId, branch }) => ({
      workspaceId,
      title: profiles?.get(workspaceId)?.title ?? branch,
    })),
    mayMissMore: !allTakenBack(replaced),
  };
}
