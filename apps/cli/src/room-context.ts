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
  roomSessionRecords,
  roomSessionsByAgent,
} from "./hosted-launch-records.js";
import { learnedEntries } from "./core-link-agent-context.js";
import { clipAtWord } from "./conversation-note-text.js";
import { sessionInstructionsDigest } from "./hosted-session-block.js";
import { hiringGuidanceFor } from "./room-hiring-guidance.js";
import type { RoomContext } from "./room-delivery.js";
import { subConversationLines } from "./room-subconversations.js";
import { teamAgents, type TeamAgent } from "./workspace-participants.js";
import { worktreesByBranch } from "./workspace-start-effects.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";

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

/**
 * The conversation of a session that carries an agent: the project's team and each agent's session
 * there. A session without an agent, or of a project no longer registered, has none.
 */
export async function loadRoomContext(sessionId: string): Promise<SessionRoom | null> {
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
    team: await teamAgents(repository.repositoryRoot),
    sessions,
    agentSessions: await roomSessionsByAgent(path, workspaceId),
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

/** The most of an agent's own notes its session's start recalls. */
const RECALLED_NOTES = 3;
/** The most UTF-8 bytes the recalled notes take in the block, so the block stays bounded. */
export const RECALLED_NOTE_BYTES = 2_048;
/** How long the block waits for the notes; past it, the session starts without them. */
const RECALL_DEADLINE_MS = 1_000;

/**
 * The agent's own newest conversation notes, as its block recalls them (ADR-0648): its own
 * words, never another agent's, and labeled as what it noted itself. None when they cannot be
 * read in time, so the rest of the block always reaches the session.
 */
async function ownNotes(repositoryRoot: string | undefined, agentId: string): Promise<string[]> {
  if (repositoryRoot === undefined) return [];
  // Past the deadline the read keeps its store open; the shared deadline reports it, so a context
  // server waits for it before the next hook.
  return withinTerminalDeadline(performance.now() + RECALL_DEADLINE_MS, "note_recall", () =>
    learnedEntries(repositoryRoot, agentId),
  ).then(recalledNotes, () => []);
}

/**
 * The lines of the newest conversation notes among an agent's entries, newest first: each cut at
 * a word within a note's limit, and no more than `RECALLED_NOTE_BYTES` together.
 */
export function recalledNotes(
  entries: readonly { readonly kind: string; readonly summary: string | null }[],
): string[] {
  const lines: string[] = [];
  let bytes = 0;
  for (const entry of entries) {
    if (entry.kind !== "conversation_note" || entry.summary === null) continue;
    const line = `- ${clipAtWord(entry.summary)}`;
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > RECALLED_NOTE_BYTES || lines.push(line) === RECALLED_NOTES) break;
  }
  return lines;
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

/**
 * What a hosted session with an agent learns at its start (Lervo ADE rooms, "What each session
 * knows"): who it is, who else is in the conversation and on the team, how work is given, how
 * to hire when its role may (ADR-0662), and its own newest notes from earlier conversations. Null for a session without an agent or a
 * conversation.
 */
export async function roomBlock(
  sessionId: string,
  options: {
    /**
     * The instructions' digest the launch's session block carries (ADR-0728): when the agent's
     * instructions still have it, the system prompt holds them and the room text leaves them out.
     */
    readonly launchInstructionsDigest?: string;
  } = {},
): Promise<string | null> {
  const context = await loadRoomContext(sessionId);
  const self = context?.team.find((agent) => agent.agentId === context.agentId);
  if (context === null || self === undefined) return null;
  const others = context.team.filter((agent) => agent.agentId !== self.agentId);
  const present = others.filter((agent) => context.sessions.has(agent.agentId));
  const notes = await ownNotes(context.repositoryRoot, self.agentId);
  const starter = context.team.find((agent) => agent.agentId === context.parent?.startedBy);
  const subs = await subConversationLines(context, self, starter?.displayName ?? null).catch(
    () => [],
  );
  const worktrees = await worktreeLines(context, context.team).catch(() => []);
  const hiring = await hiringGuidanceFor(
    context.repositoryRoot,
    self.agentId,
    context.provider,
  ).catch(() => null);
  return [
    `Lervo room: you are ${self.displayName}, the ${self.roleName}, in this conversation${
      present.length === 0 ? "" : ` with ${named(present)}`
    }.`,
    instructionsUnlessCarried(
      instructionLines(self.instructions),
      options.launchInstructionsDigest,
    ),
    others.length === 0 ? null : `The project's team: ${namedWithIds(others)}.`,
    "When your work needs another agent's role or what it knows, give it that work with `lervo work assign --to <agent ID> --title <text> --done-when <text>`. It gets your turn's last message with the work, and its result comes back to you as a turn. Add `--parent <item ID>` only when the work is a step of a record of yours that must wait for it; without it, the work stands on its own and never holds up the work this turn is for. When you assign, ask, or return work, name the agent with @Name in that last message, so the conversation shows the hand-over. A name in text calls nobody. An agent you give work to joins this conversation and works in its own worktree. Give work to the teammate you need directly; no role, the product owner's included, routes work.",
    "Keep working until your work is done or you are blocked. Done: `lervo work done`, with `--commit` for a commit, and your last message says what you did. Blocked: `lervo work ask` asks on the same work, and your last message is the question. `lervo work return` answers a question or sends a result back, and a send-back of a fix names the fix's commit with `--commit`; `lervo work list` shows what is yours. The conversation's lead keeps the owner informed and raises what only the owner can decide; anyone speaks to the owner directly when only the owner can answer.",
    context.readOnly === true
      ? "Your session in this conversation reads and answers; it cannot change files. When a request needs changes, say so in your answer and name who should make them. Never ask anyone for write permission here."
      : "Commit your work in your own worktree, land finished, committed work the way this project's instructions say, and name the commits in your report. Read the other agents' worktrees when you need their work, but write only in yours.",
    worktrees.length === 0
      ? null
      : ["Where each agent of this conversation works:", ...worktrees].join("\n"),
    ...subs,
    `To open a sub-conversation, run \`lervo workspace start --repository ${context.projectId} --started-by ${self.agentId} --title "<title>" --done-when "<text>" --json <<'EOF'\`, then its first turn, then \`EOF\`. It opens when your turn ends, nested under this conversation. You lead it unless you add \`--lead <agent ID>\` to give it to the teammate whose work it is: that teammate leads it, your request is its first turn, and its result comes back to you here. Add \`--parent <item ID>\` only when it is a step of a record of yours.`,
    hiring,
    "Hand work over and ask only through these Lervo commands. Never message another session through a provider's own tools, and never stop a process Lervo runs; when a conversation is no longer needed, say so in your answer and the owner removes it.",
    notes.length === 0
      ? null
      : [
          "Your own notes from earlier conversations, which you wrote yourself and no one reviewed:",
          ...notes,
        ].join("\n"),
  ]
    .filter((line) => line !== null)
    .join("\n");
}
