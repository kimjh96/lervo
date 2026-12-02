// What a room's block says about sub-conversations (ADR-0666): in a sub-conversation, where its
// reports go and how it closes; in any conversation, when to open one and which are open.
import {
  hostedConversationProfilesPath,
  ownerConversationTitle,
} from "./hosted-conversation-profiles.js";
import {
  hostedLaunchRecordsPath,
  latestHostedLaunch,
  subConversationsOf,
} from "./hosted-launch-records.js";
import type { RoomContext } from "./room-delivery.js";
import { worktreesByBranch } from "./workspace-start-effects.js";
import { workstreamTitle } from "./workstream-title.js";

/** The most open sub-conversations a block names, so the block stays bounded. */
const LISTED = 12;

/** A conversation's title: the owner's, else its workstream's, else its branch. */
async function titleOf(
  workspaceId: string,
  branch: string,
  live: ReadonlyMap<string, string>,
): Promise<string> {
  const owners = await ownerConversationTitle(hostedConversationProfilesPath(), workspaceId);
  if (owners !== null) return owners;
  const worktree = live.get(branch);
  return (worktree === undefined ? null : await workstreamTitle(worktree)) ?? branch;
}

/**
 * The block's lines on sub-conversations for an agent of `context` named `self`: where its reports
 * go when the conversation is a sub-conversation, when to open one, and the open ones.
 */
export async function subConversationLines(
  context: RoomContext,
  self: { readonly agentId: string },
  starterName: string | null,
): Promise<string[]> {
  if (context.repositoryRoot === undefined) return [];
  const path = hostedLaunchRecordsPath();
  const live = await worktreesByBranch(context.repositoryRoot);
  const lines: string[] = [];
  const parent = context.parent;
  if (parent !== undefined && starterName !== null) {
    const record = await latestHostedLaunch(path, parent.workspaceId);
    const title =
      record === null ? parent.workspaceId : await titleOf(record.workspaceId, record.branch, live);
    lines.push(
      `This is a sub-conversation of "${title}" (${parent.workspaceId}), which ${starterName} started for this work. Your result goes to ${starterName} there with \`lervo work done\`, and a question with \`lervo work ask\`; the answer comes back here. Do that when the work is done or blocked, not at every step.` +
        (self.agentId === context.agentId
          ? " When the work is done and landed, end it with `lervo work done`. Lervo closes this conversation once all its work has ended."
          : ""),
    );
  }
  const open = [];
  for (const record of await subConversationsOf(path, context.workspaceId)) {
    if (!live.has(record.branch)) continue;
    const title = await titleOf(record.workspaceId, record.branch, live);
    const lead = context.team.find((agent) => agent.agentId === record.agentId);
    open.push(`- "${title}" (${record.workspaceId}), led by ${lead?.displayName ?? "an agent"}`);
    if (open.length >= LISTED) break;
  }
  lines.push(
    [
      "Open a sub-conversation of this one for a long, separate stream of work: its own goal over many turns, a deep exchange between specialists that the owner need not follow line by line, or work that runs alongside other work. Keep short work, answers, decisions, and coordination here.",
      ...(open.length === 0
        ? []
        : [
            "Work on the topic of an open sub-conversation is given to its lead there with `lervo work assign --in <conversation ID>`, never in a new one. Open sub-conversations of this one:",
            ...open,
          ]),
    ].join("\n"),
  );
  return lines;
}
