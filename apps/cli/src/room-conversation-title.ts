// A conversation's title, as a room names it to an agent (Lervo ADE rooms): the owner's, else its
// workstream's, else its branch.
import {
  hostedConversationProfilesPath,
  ownerConversationTitle,
} from "./hosted-conversation-profiles.js";
import { workstreamTitle } from "./workstream-title.js";

/** The title of a conversation on `branch`, whose project's worktrees are `live`. */
export async function titleOf(
  workspaceId: string,
  branch: string,
  live: ReadonlyMap<string, string>,
): Promise<string> {
  const owners = await ownerConversationTitle(hostedConversationProfilesPath(), workspaceId);
  if (owners !== null) return owners;
  const worktree = live.get(branch);
  return (worktree === undefined ? null : await workstreamTitle(worktree)) ?? branch;
}
