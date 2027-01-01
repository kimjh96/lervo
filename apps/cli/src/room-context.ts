// What the resident core loads about a session's conversation (Lervo ADE rooms, "Routing").
import {
  defaultRepositoryRegistryPath,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import {
  conversationOf,
  hostedLaunchRecordsPath,
  latestHostedLaunch,
  latestHostedLaunchOfSession,
  readContinuedSessions,
} from "./hosted-launch-records.js";
import { roomSessionRecords, roomSessionsByAgent } from "./hosted-launch-conversations.js";
import { sessionInstructionsDigest } from "./hosted-session-block.js";
import type { RoomContext } from "./room-delivery.js";
import { roomGuide, roomGuideDigest, roomGuideText } from "./room-guide.js";
import { subConversationLines } from "./room-subconversations.js";
import type { StartSection } from "./session-start-sections.js";
import { teamAgents, type TeamAgent } from "./workspace-participants.js";
import { worktreesByBranch } from "./workspace-start-effects.js";

/** A session's conversation, and whether the session joined it with read access only. */
export interface SessionRoom extends RoomContext {
  /**
   * The session reads and answers, never writes: it joined by a mention before members worked in
   * their own workspaces (ADR-0661).
   */
  readonly readOnly?: boolean;
  /** Each agent's branch in the conversation: the lead's worktree's, or a member's own. */
  readonly branches: ReadonlyMap<string, string>;
}

/** Reads the team of the project at a repository root. */
export type TeamOf = (repositoryRoot: string) => Promise<readonly TeamAgent[]>;

/**
 * The conversation of a session that carries an agent: the project's team and each agent's session
 * there. A session without an agent, or of a project no longer registered, has none. A reader of
 * several conversations at once gives `teamOf`, so it reads each project's team once.
 */
export async function loadRoomContext(
  sessionId: string,
  teamOf: TeamOf = teamAgents,
): Promise<SessionRoom | null> {
  const path = hostedLaunchRecordsPath();
  const record = await latestHostedLaunchOfSession(path, sessionId);
  if (record?.agentId === undefined) return null;
  const repository = await resolveRegisteredRepository({
    registryPath: defaultRepositoryRegistryPath(),
    projectId: record.projectId,
  }).catch(() => null);
  if (repository === null) return null;
  // A member's session takes part in the conversation its own workspace belongs to.
  const workspaceId = conversationOf(record);
  // A sub-conversation's reports to the agent that started it go up to its parent (ADR-0666).
  const lead = await latestHostedLaunch(path, workspaceId);
  const sessions = new Map<string, string>();
  const branches = new Map<string, string>();
  for (const room of await roomSessionRecords(path, workspaceId))
    if (room.agentId !== undefined) {
      sessions.set(room.agentId, room.sessionId);
      branches.set(room.agentId, room.branch);
    }
  return {
    workspaceId,
    projectId: record.projectId,
    repositoryRoot: repository.repositoryRoot,
    provider: record.provider,
    agentId: record.agentId,
    ...(lead?.agentId === undefined ? {} : { leadAgentId: lead.agentId }),
    team: await teamOf(repository.repositoryRoot),
    sessions,
    agentSessions: await roomSessionsByAgent(path, workspaceId),
    continuedSessions: await readContinuedSessions(path),
    branches,
    ...(lead?.parent !== undefined && lead.startedBy !== undefined
      ? { parent: { workspaceId: lead.parent, startedBy: lead.startedBy } }
      : {}),
    ...(record.access === "read" ? { readOnly: true } : {}),
  };
}

/**
 * Where each agent of the conversation works (ADR-0661): a line per agent with its worktree, the
 * session's own first. None when the worktrees cannot be listed.
 */
async function worktreeLines(context: SessionRoom, team: readonly TeamAgent[]): Promise<string[]> {
  if (context.repositoryRoot === undefined) return [];
  const live = await worktreesByBranch(context.repositoryRoot);
  const ordered = [...context.branches].sort(
    ([left], [right]) => Number(right === context.agentId) - Number(left === context.agentId),
  );
  return ordered.flatMap(([agentId, branch]) => {
    const path = live.get(branch);
    const agent = team.find((candidate) => candidate.agentId === agentId);
    if (path === undefined || agent === undefined) return [];
    return [`- ${agentId === context.agentId ? "You" : agent.displayName}: ${path}`];
  });
}

function named(agents: readonly { displayName: string; roleName: string }[]): string {
  return agents.map((agent) => `${agent.displayName} (${agent.roleName})`).join(", ");
}

/** The team with each agent's ID, which a conversation handed to a teammate names (ADR-0657). */
function namedWithIds(
  agents: readonly { agentId: string; displayName: string; roleName: string }[],
): string {
  return agents
    .map((agent) => `${agent.displayName} (${agent.roleName}, ${agent.agentId})`)
    .join(", ");
}

/**
 * The owner's instructions for this agent alone, in the owner's words (pli_713c2e93), and apart
 * from them its defaults, from its role and the repository (pli_052e709f). The room block carries them at every session start and after every compaction, so they stay in the context
 * for every turn; a prompt's own context is too small for them.
 */
export function instructionLines(instructions: TeamAgent["instructions"]): string | null {
  const listed = (items: NonNullable<TeamAgent["instructions"]>) =>
    items.map(({ kind, text }) => `- (${kind}) ${text.replaceAll("\n", "\n  ")}`);
  const owners = (instructions ?? []).filter((item) => !item.byDefault);
  const defaults = (instructions ?? []).filter((item) => item.byDefault);
  // A default is never shown as the owner's words (pli_052e709f).
  const parts = [
    owners.length === 0
      ? null
      : [
          "The owner's instructions for you, in the owner's own words; follow them in every reply:",
          ...listed(owners),
        ].join("\n"),
    defaults.length === 0
      ? null
      : [
          "Your default instructions, from your role and this repository, until the owner gives their own; follow them too:",
          ...listed(defaults),
        ].join("\n"),
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join("\n");
}

/** The instruction text, or null when the launch's session block holds this very text. */
function instructionsUnlessCarried(
  text: string | null,
  carried: string | undefined,
): string | null {
  return carried !== undefined && sessionInstructionsDigest(text) === carried ? null : text;
}

/** What the session's launch put in its system prompt, by digest (ADR-0728, ADR-0919). */
export interface LaunchCarried {
  /** The instructions' digest: while the agent's instructions still have it, they are left out. */
  readonly launchInstructionsDigest?: string;
  /** The room guide's digest: while the guide still has it, it is left out. */
  readonly launchGuideDigest?: string;
}

/**
 * What a hosted session with an agent learns at its start (Lervo ADE rooms, "What each session
 * knows"), as sections of the start's answer: who it is, its instructions, who is on the team,
 * where each works, and, unless the launch carries it, the room guide. Null for a session without
 * an agent or a conversation.
 */
export async function roomSections(
  sessionId: string,
  carried: LaunchCarried = {},
): Promise<StartSection[] | null> {
  const context = await loadRoomContext(sessionId);
  const self = context?.team.find((agent) => agent.agentId === context.agentId);
  if (context === null || self === undefined) return null;
  const others = context.team.filter((agent) => agent.agentId !== self.agentId);
  const present = others.filter((agent) => context.sessions.has(agent.agentId));
  const starter = context.team.find((agent) => agent.agentId === context.parent?.startedBy);
  const subs = await subConversationLines(context, self, starter?.displayName ?? null).catch(
    () => [],
  );
  const worktrees = await worktreeLines(context, context.team).catch(() => []);
  const guide = await roomGuide({
    repositoryRoot: context.repositoryRoot,
    projectId: context.projectId,
    agentId: self.agentId,
    provider: context.provider,
    readOnly: context.readOnly === true,
  });
  const section = (
    kind: StartSection["kind"],
    name: string,
    text: string | null,
  ): StartSection[] => (text === null ? [] : [{ kind, name, text }]);
  return [
    ...section(
      "identity",
      "who you are in this conversation",
      `Lervo room: you are ${self.displayName}, the ${self.roleName}, in this conversation${
        present.length === 0 ? "" : ` with ${named(present)}`
      }.`,
    ),
    ...section(
      "identity",
      "your instructions",
      instructionsUnlessCarried(
        instructionLines(self.instructions),
        carried.launchInstructionsDigest,
      ),
    ),
    ...section(
      "team",
      "the project's team",
      others.length === 0 ? null : `The project's team: ${namedWithIds(others)}.`,
    ),
    ...section(
      "team",
      "where each agent works",
      worktrees.length === 0
        ? null
        : ["Where each agent of this conversation works:", ...worktrees].join("\n"),
    ),
    ...section("team", "sub-conversations", subs.length === 0 ? null : subs.join("\n")),
    ...(carried.launchGuideDigest === roomGuideDigest(roomGuideText(guide)) ? [] : guide),
  ];
}
