// How the conversation a delivered turn crossed from relates to the one that shows it (ADR-0763):
// from the sub-conversation links the launch records keep (ADR-0666), never from the turn's text.
import {
  conversationOf,
  hostedLaunchRecordsPath,
  readHostedLaunchRecords,
  type HostedLaunchRecord,
} from "./hosted-launch-records.js";

/** `parent` for a turn from the receiving conversation's parent, `sub` for one from its sub-conversation. */
export type CrossedRelation = "parent" | "sub";

/** Each source conversation's relation to one receiving conversation. */
export type RelationOf = (source: string) => CrossedRelation | undefined;

/** A conversation and the conversation it is a sub-conversation of. */
export interface ConversationLink {
  readonly workspaceId: string;
  readonly parent?: { readonly workspaceId: string };
}

/** How `source` relates to `receiving`; none for the same conversation or any other one. */
export function crossedRelation(
  receiving: ConversationLink,
  source: ConversationLink,
): CrossedRelation | undefined {
  if (receiving.parent?.workspaceId === source.workspaceId) return "parent";
  if (source.parent?.workspaceId === receiving.workspaceId) return "sub";
  return undefined;
}

/**
 * Of one reading of the launch records, each source's relation to the conversation `workspaceId`
 * takes part in: a member's workspace counts as its conversation, as a lead's own does.
 */
export function crossedRelations(
  records: readonly HostedLaunchRecord[],
  workspaceId: string,
): RelationOf {
  const link = (id: string): ConversationLink => {
    const own = records.findLast((record) => record.workspaceId === id);
    const conversation = own === undefined ? id : conversationOf(own);
    const parent = records.findLast(
      (record) => record.workspaceId === conversation && record.access !== "read",
    )?.parent;
    return parent === undefined
      ? { workspaceId: conversation }
      : { workspaceId: conversation, parent: { workspaceId: parent } };
  };
  const receiving = link(workspaceId);
  return (source) => crossedRelation(receiving, link(source));
}

/**
 * The same from the host's launch records. Records that cannot be read name no relation, and the
 * turn still shows the conversation it came from.
 */
export async function readCrossedRelations(
  workspaceId: string,
  path: string = hostedLaunchRecordsPath(),
): Promise<RelationOf> {
  const records = await readHostedLaunchRecords(path).catch(() => []);
  return crossedRelations(records, workspaceId);
}
