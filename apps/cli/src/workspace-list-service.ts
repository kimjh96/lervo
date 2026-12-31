// `workspace.list` and `repository.list`: what the ADE's start screen and workspace list show.

import { inOneOrder } from "@lervo/name-order-contract";
import { readProjectProfile } from "@lervo/project";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
  type RepositoryRegistration,
} from "@lervo/repository-registry";
import { conversationOrder, type RoomSession } from "@lervo/session-host-contract";

import {
  type HostedConversationProfile,
  hostedConversationProfilesPath,
  readHostedConversationProfiles,
} from "./hosted-conversation-profiles.js";
import {
  conversationOf,
  type HostedLaunchRecord,
  hostedLaunchRecordsPath,
  isConversationLead,
  listedTime,
  readHostedLaunchRecords,
} from "./hosted-launch-records.js";
import { conversationAncestors } from "./conversation-ancestry.js";
import { hostedProviderModes } from "./hosted-session-adapters.js";
import { listWorktreesOrNone, type WorktreeListing } from "./workspace-start-effects.js";
import { repositoryKnowledgeEmptyHost } from "./repository-knowledge-empty-host.js";
import { worktreeOfRecord } from "./workspace-worktree.js";
import { workstreamTitle } from "./workstream-title.js";

/** Workspaces in one answer, newest first. */
export const MAX_LISTED_WORKSPACES = 100;

export interface RepositorySummary {
  projectId: string;
  name: string;
  /** This host has none of the repository's Lervo knowledge (ADR-0687, "A fresh host"). */
  knowledgeEmptyHost?: boolean;
}

export interface WorkspaceSummary {
  workspaceId: string;
  projectId: string;
  repositoryName: string;
  branch: string;
  title: string | null;
  provider: string;
  conversationMode: "native" | "cli";
  /** The modes the workspace's provider offers; only its last mode when no adapter admits it. */
  conversationModes: ("native" | "cli")[];
  sessionId: string;
  preparedAt: string;
  /** The writing agent, and every agent of the conversation: those it started with, then joiners. */
  agentId?: string;
  participants?: string[];
  /** Each participant's session, the lead's first (Lervo ADE rooms). */
  sessions?: RoomSession[];
  /** The latest activity the list orders by. */
  activeAt: string;
  /** When the owner pinned the conversation (Lervo ADE sessions, "Renaming and pinning"). */
  pinnedAt?: string;
  /**
   * The conversation this one is a sub-conversation of, the conversations above it nearest first,
   * and when its work was done (ADR-0666).
   */
  parentWorkspaceId?: string;
  ancestorWorkspaceIds?: string[];
  doneAt?: string;
}

/**
 * A workspace's lead record, the newest record of each agent in it, and its last activity: the
 * latest time any of its records places it in the list, so a reopen never moves it down.
 */
interface ListedWorkspace {
  lead: HostedLaunchRecord;
  /** The conversations above it, nearest first, closed ones included. */
  ancestors: string[];
  agents: Map<string, HostedLaunchRecord>;
  activeAt: string;
  /** What the owner set for the conversation: its title and pin. */
  profile?: HostedConversationProfile;
  pinnedAt?: string;
}

/** The host's registered repositories, by name. */
/**
 * The registered repositories with their profiles: display name and mark, and this host's root,
 * which the interface uses only to show the folder (Lervo ADE projects, "Core link").
 */
export async function listRepositories(): Promise<{ repositories: RepositorySummary[] }> {
  const registrations = await listRegisteredRepositories(defaultRepositoryRegistryPath());
  const repositories = await Promise.all(
    registrations.map(async ({ projectId, name, repositoryRoot }) => {
      const read = await readProjectProfile(repositoryRoot).catch(() => ({
        state: "absent" as const,
      }));
      const profile = read.state === "present" ? read.profile : null;
      const emptyHost = await repositoryKnowledgeEmptyHost(projectId, repositoryRoot);
      return {
        projectId,
        name,
        displayName: profile?.displayName ?? name,
        mark: profile?.mark ?? null,
        root: repositoryRoot,
        // Unreadable stays unsaid: the interface shows no notice it cannot stand behind.
        ...(emptyHost === null ? {} : { knowledgeEmptyHost: emptyHost }),
      };
    }),
  );
  return {
    repositories: repositories.sort((left, right) =>
      inOneOrder(left.displayName, right.displayName),
    ),
  };
}

async function latestRecords(): Promise<ListedWorkspace[]> {
  const records = await readHostedLaunchRecords(hostedLaunchRecordsPath());
  // Only the lead's record leads, and the newest one does. A member's record may come before it:
  // the bound of kept records dropped the lead's older ones, so its next launch is the first kept.
  // Before 2026-11-29 the list skipped such members, and a conversation showed only its lead.
  const leads = new Map<string, HostedLaunchRecord>();
  for (const record of records)
    if (isConversationLead(record, record.workspaceId)) leads.set(record.workspaceId, record);
  const listed = new Map<string, ListedWorkspace>();
  for (const record of records) {
    // A member's record belongs to its conversation, never lists on its own (ADR-0661).
    const conversation = conversationOf(record);
    const lead = leads.get(conversation);
    if (lead === undefined) continue;
    const known = listed.get(conversation);
    const agents = known?.agents ?? new Map<string, HostedLaunchRecord>();
    if (record.agentId !== undefined) agents.set(record.agentId, record);
    const listedAt = listedTime(record);
    const activeAt = known === undefined || listedAt > known.activeAt ? listedAt : known.activeAt;
    const ancestors =
      known?.ancestors ??
      conversationAncestors(lead.workspaceId, lead.parent, (id) => leads.get(id)?.parent);
    listed.set(conversation, { lead, agents, activeAt, ancestors });
  }
  return [...listed.values()].sort((left, right) => inOneOrder(right.activeAt, left.activeAt));
}

/** The conversation's agents and their sessions: the lead first, then those who joined. */
function roomOf(workspace: ListedWorkspace): Pick<WorkspaceSummary, "participants" | "sessions"> {
  const joined = [...workspace.agents.values()].filter(
    (record) => !isConversationLead(record, workspace.lead.workspaceId),
  );
  const started = workspace.lead.participants ?? [];
  const participants = [
    ...started,
    ...joined.map((record) => record.agentId as string).filter((id) => !started.includes(id)),
  ];
  const lead = workspace.lead.agentId;
  const sessions = [
    ...(lead === undefined
      ? []
      : [{ agentId: lead, sessionId: workspace.lead.sessionId, access: "write" as const }]),
    // A member writes in its own workspace (ADR-0661); an agent that joined before it reads.
    ...joined.map((record) => ({
      agentId: record.agentId as string,
      sessionId: record.sessionId,
      access: record.access === "read" ? ("read" as const) : ("write" as const),
    })),
  ];
  return {
    ...(participants.length === 0 ? {} : { participants }),
    ...(sessions.length === 0 ? {} : { sessions }),
  };
}

/**
 * The listed workspaces in the list's order: pinned first, then latest activity first, so the
 * bound never drops a pinned conversation.
 */
async function listedInOrder(): Promise<ListedWorkspace[]> {
  const profiles = await readHostedConversationProfiles(hostedConversationProfilesPath());
  return conversationOrder(
    (await latestRecords()).map((listed) => {
      const profile = profiles.get(listed.lead.workspaceId);
      return profile === undefined
        ? listed
        : {
            ...listed,
            profile,
            ...(profile.pinnedAt === undefined ? {} : { pinnedAt: profile.pinnedAt }),
          };
    }),
  );
}

/** An open conversation, and the project it belongs to. */
interface OpenWorkspace {
  listed: ListedWorkspace;
  repository: RepositoryRegistration;
}

/**
 * Each workspace's worktree, or null when none is left, all looked for at once: the start screen
 * waits for them. A project's worktree listing is asked for at most once, and only when one of its
 * workspaces does not stand where Lervo made it.
 */
async function worktreesOf(open: readonly OpenWorkspace[]): Promise<(string | null)[]> {
  const listings = new Map<string, Promise<WorktreeListing>>();
  const listing =
    ({ projectId, repositoryRoot }: RepositoryRegistration) =>
    () => {
      const asked = listings.get(projectId) ?? listWorktreesOrNone(repositoryRoot);
      listings.set(projectId, asked);
      return asked;
    };
  return Promise.all(
    // A conversation whose worktree checked out another branch is still that conversation.
    open.map(({ listed, repository }) =>
      worktreeOfRecord(repository.repositoryRoot, listed.lead, listing(repository)),
    ),
  );
}

/**
 * The workspaces with a hosted launch on this host whose worktree still exists, pinned first and
 * then newest first. It reads each workspace's own Git entry, and one workstream file per
 * workspace whose owner gave it no title.
 */
export async function listWorkspaces(): Promise<{ workspaces: WorkspaceSummary[] }> {
  const registrations = new Map(
    (await listRegisteredRepositories(defaultRepositoryRegistryPath())).map((registration) => [
      registration.projectId,
      registration,
    ]),
  );
  const open = (await listedInOrder()).flatMap((listed): OpenWorkspace[] => {
    const repository = registrations.get(listed.lead.projectId);
    // Closed, and only its worktree was left (ADR-0700).
    const closed = listed.lead.retiredAt !== undefined;
    return closed || repository === undefined ? [] : [{ listed, repository }];
  });
  const worktrees = await worktreesOf(open);
  const workspaces: WorkspaceSummary[] = [];
  for (const [place, { listed, repository }] of open.entries()) {
    if (workspaces.length >= MAX_LISTED_WORKSPACES) break;
    const record = listed.lead;
    const worktree = worktrees[place] ?? null;
    if (worktree === null) continue;
    workspaces.push({
      workspaceId: record.workspaceId,
      projectId: record.projectId,
      repositoryName: repository.name,
      branch: record.branch,
      title: listed.profile?.title ?? (await workstreamTitle(worktree)),
      provider: record.provider,
      conversationMode: record.conversationMode,
      conversationModes: hostedProviderModes(record.provider) ?? [record.conversationMode],
      sessionId: record.sessionId,
      preparedAt: record.preparedAt,
      ...(record.agentId === undefined ? {} : { agentId: record.agentId }),
      ...roomOf(listed),
      activeAt: listed.activeAt,
      ...(listed.pinnedAt === undefined ? {} : { pinnedAt: listed.pinnedAt }),
      ...(record.parent === undefined ? {} : { parentWorkspaceId: record.parent }),
      ...(listed.ancestors.length === 0 ? {} : { ancestorWorkspaceIds: listed.ancestors }),
      ...(listed.profile?.doneAt === undefined ? {} : { doneAt: listed.profile.doneAt }),
    });
  }
  return { workspaces };
}
