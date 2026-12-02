// A conversation's title, as a room names it to an agent (Lervo ADE rooms): the owner's, else its
// workstream's, else its branch.
import {
  defaultRepositoryRegistryPath,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import {
  hostedConversationProfilesPath,
  ownerConversationTitle,
} from "./hosted-conversation-profiles.js";
import { hostedLaunchRecordsPath, latestHostedLaunch } from "./hosted-launch-records.js";
import { worktreesByBranch } from "./workspace-start-effects.js";
import { workstreamTitle } from "./workstream-title.js";

/** The title of a conversation, or null when it cannot say. */
export type ConversationTitle = (workspaceId: string) => Promise<string | null>;

/** How long a batch waits for its conversations' titles before it names them by ID. */
export const TITLES_WAIT_MS = 1_000;
/** The longest title a batch shows. */
const TITLE_CHARACTERS = 80;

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

/** The title of the conversation `workspaceId`, found from its newest launch record. */
export const conversationTitle: ConversationTitle = async (workspaceId) => {
  const record = await latestHostedLaunch(hostedLaunchRecordsPath(), workspaceId);
  if (record === null) return null;
  const repository = await resolveRegisteredRepository({
    registryPath: defaultRepositoryRegistryPath(),
    projectId: record.projectId,
  });
  return titleOf(workspaceId, record.branch, await worktreesByBranch(repository.repositoryRoot));
};

/**
 * The titles of `workspaceIds` that are known within `waitMs`, each on one bounded line. A title
 * that fails or comes late is left out, so a message is never held up or lost over it.
 */
export async function titlesOf(
  workspaceIds: Iterable<string>,
  title: ConversationTitle | undefined,
  waitMs = TITLES_WAIT_MS,
): Promise<ReadonlyMap<string, string>> {
  const titles = new Map<string, string>();
  if (title === undefined) return titles;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), waitMs);
  });
  const found = [...new Set(workspaceIds)].map(async (workspaceId) => {
    const read = Promise.resolve()
      .then(() => title(workspaceId))
      .catch(() => null);
    const line = (await Promise.race([read, late]))?.replace(/\s+/gu, " ").trim() ?? "";
    const characters = [...line];
    if (characters.length > TITLE_CHARACTERS)
      titles.set(workspaceId, `${characters.slice(0, TITLE_CHARACTERS - 1).join("")}…`);
    else if (line !== "") titles.set(workspaceId, line);
  });
  await Promise.all(found).finally(() => clearTimeout(timer));
  return titles;
}
