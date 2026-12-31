import { rememberRepositorySnapshotCaches } from "@lervo/orchestrator";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import { cliCommandCatalog } from "./cli-command-catalog.js";
import { CommandFailure } from "./command-error-output.js";
import { dropWritesToClosedPipes } from "./core-link-pipes.js";
import { type CoreLinkHandlers, CoreLinkServer } from "./core-link-server.js";
import {
  createHostedStreamDecoder,
  hostedSessionSettingsOutdated,
  listHostedProviders,
} from "./hosted-session-adapters.js";
import { runCoreLinkAgentCommand } from "./core-link-agent-commands.js";
import { runCoreLinkProjectCommand } from "./core-link-project-commands.js";
import { runCoreLinkWorkspaceCommand } from "./core-link-workspace-commands.js";
import { listRepositories, listWorkspaces } from "./workspace-list-service.js";
import {
  parseConversationMode,
  startWorkspaceFromInstruction,
} from "./workspace-launch-service.js";
import { openWorkspace } from "./workspace-open-service.js";
import { WorkspaceTranscripts } from "./workspace-transcript-service.js";
import { recordHostedTurnUsage } from "./hosted-turn-usage-events.js";
import { reconcileExitedSession } from "./hosted-session-reconciliation.js";
import { uncheckedExitMessage } from "./reconciliation-message.js";
import { recordOutgrownCommand } from "./hosted-outgrown-command.js";
import { recordHostedSessionExit } from "./hosted-session-exit.js";
import { readLeftWorktrees } from "./hosted-workspace-left-worktrees.js";
import { retireHostedWorkspace } from "./hosted-workspace-retire.js";
import { hostedWorkspaceRetireEffects } from "./hosted-workspace-retire-effects.js";
import { hostLeftWorktreeRetry, retryLeftWorktrees } from "./left-worktree-retry.js";
import { pruneHostMergedBranches } from "./merged-branch-prune.js";
import { joinWorkspaceRoom, routeRoomTurn } from "./workspace-room.js";
import { residentCoreLinkHandlers } from "./core-link-resident-handlers.js";
import { restoreRetiredWorkspace } from "./workspace-restore.js";
import { workspaceRestoreEffects } from "./workspace-restore-effects.js";
import { loadRoomContext } from "./room-context.js";
import { readCrossedRelations } from "./room-crossed-relation.js";
import { roomAnswers } from "./room-answers.js";
import { readWork } from "./work-read.js";
import { readOwnerAttention } from "./owner-attention-read.js";
import { RestingOutputPasses, startRestingOutputPass } from "./resting-output-passes.js";
import { removeOldWorkWords } from "./work-words-store.js";
import { closeUnusedPlaces, hostUnusedPlaceClosing } from "./unused-agent-places-close.js";

const transcripts = new WorkspaceTranscripts();

/** The `workspace.start` arguments the core link accepts. */
function startArguments(arguments_: Record<string, unknown>) {
  const { instruction, repository, provider, mode, model, participants, questions } = arguments_;
  const optional = (value: unknown) => value === undefined || typeof value === "string";
  if (
    typeof instruction !== "string" ||
    typeof repository !== "string" ||
    !optional(provider) ||
    !optional(model) ||
    !(questions === undefined || typeof questions === "boolean")
  )
    throw new CommandFailure(
      "launch_intent_invalid",
      "workspace.start takes instruction and repository, and optionally provider, mode, model, participants, and questions.",
    );
  const requested = parseConversationMode(mode);
  return {
    instruction,
    repository,
    ...(requested === undefined ? {} : { mode: requested }),
    ...(typeof provider === "string" ? { provider } : {}),
    ...(typeof model === "string" ? { model } : {}),
    // Checked against the project's agents when the workspace starts.
    ...(participants === undefined ? {} : { participants }),
    ...(questions === true ? { questions } : {}),
  };
}

export const coreLinkHandlers: CoreLinkHandlers = {
  startWorkspace: (arguments_) => startWorkspaceFromInstruction(startArguments(arguments_)),
  listWorkspaces,
  listRepositories,
  listProviders: () => listHostedProviders(),
  runWorkspaceCommand: runCoreLinkWorkspaceCommand,
  runProjectCommand: runCoreLinkProjectCommand,
  runAgentCommand: runCoreLinkAgentCommand,
  joinRoom: joinWorkspaceRoom,
  loadRoomContext,
  crossedRelations: (workspaceId) => readCrossedRelations(workspaceId),
  routeRoom: routeRoomTurn,
  roomAnswers,
  readWork,
  readAttention: readOwnerAttention,
  openWorkspace,
  createDecoder: createHostedStreamDecoder,
  settingsOutdated: hostedSessionSettingsOutdated,
  readTranscript: (workspaceId, read) => transcripts.read(workspaceId, read),
  retireWorkspace: (workspaceId, options) =>
    retireHostedWorkspace(workspaceId, hostedWorkspaceRetireEffects(), options),
  leftWorktrees: (workspaceId) => readLeftWorktrees(workspaceId, hostedWorkspaceRetireEffects()),
  restoreWorkspace: (workspaceId) =>
    restoreRetiredWorkspace(workspaceId, workspaceRestoreEffects()),
  recordSessionExit: async (sessionId, exitCode) => {
    try {
      return await recordHostedSessionExit(sessionId, exitCode);
    } finally {
      // A crash runs no `Stop`, so the lead's exit reconciles its conversation's claims.
      const { unverified, unrecorded } = await reconcileExitedSession(sessionId);
      if (unverified !== undefined)
        process.stderr.write(`${uncheckedExitMessage(sessionId, unverified, unrecorded)}\n`);
    }
  },
  recordOutgrownCommand: (sessionId, command) => recordOutgrownCommand(sessionId, command),
  recordTurnUsage: (sessionId, accounting, usage) =>
    recordHostedTurnUsage(sessionId, accounting, usage),
};

/**
 * `lervo application serve --stdio`: the resident Lervo process for one session host, which
 * starts it and speaks the core-link protocol over its standard streams. It ends when the
 * session host closes its input, and nothing else writes to its standard output.
 */
export async function serveCoreLinkOverStandardStreams(): Promise<number> {
  // Standard error is a pipe to the session host's log, so a dead session host closes it too.
  dropWritesToClosedPipes([process.stdout, process.stderr]);
  // The core warms each new conversation's snapshot cache on disk for its sessions to read; it
  // never reads one back itself, so it keeps none of them in memory (pli_b2a16e3b).
  rememberRepositorySnapshotCaches(0);
  // The usage text names every command, so it is loaded only here, where the catalog is read.
  const { cliUsage } = await import("./cli-usage.js");
  const commands = new Set(
    cliCommandCatalog(cliUsage).map((command) => command.slice("lervo ".length)),
  );
  const report = (message: string) => {
    process.stderr.write(`${message}\n`);
  };
  const restingOutput = new RestingOutputPasses(startRestingOutputPass, report);
  const handlers = residentCoreLinkHandlers(
    {
      ...coreLinkHandlers,
      recordSessionExit: async (sessionId, exitCode) => {
        try {
          return await coreLinkHandlers.recordSessionExit(sessionId, exitCode);
        } finally {
          // A place in use can come to rest only once its session ends (ADR-0888).
          restingOutput.sessionEnded();
        }
      },
    },
    commands,
    report,
    () => listRegisteredRepositories(defaultRepositoryRegistryPath()),
  );
  const server = new CoreLinkServer(handlers, (line) => {
    process.stdout.write(`${line}\n`);
  });
  // Once per start, the places agents left in conversations that go on close (ADR-0869), and what
  // earlier closes left is closed again by the same rules (ADR-0703).
  const close = (workspaceId: string) =>
    retireHostedWorkspace(workspaceId, hostedWorkspaceRetireEffects(), {
      finished: true,
      again: true,
    });
  // Then Lervo's branches whose work landed go, with what brings each back.
  const cleanup = closeUnusedPlaces(hostUnusedPlaceClosing())
    .then(
      (outcome) => {
        const counts = Object.entries(outcome);
        if (counts.some(([, count]) => count > 0))
          process.stderr.write(
            `unused_agent_places ${counts.map(([name, count]) => `${name}=${count}`).join(" ")}\n`,
          );
      },
      () => process.stderr.write("unused_agent_places_failed\n"),
    )
    .then(() => retryLeftWorktrees(hostLeftWorktreeRetry(close)))
    .then(
      ({ closedAgain, refused }) => {
        if (closedAgain.length + refused.length > 0)
          process.stderr.write(
            `left_worktrees_retried closed=${closedAgain.length} refused=${refused.length}\n`,
          );
      },
      () => process.stderr.write("left_worktrees_retry_failed\n"),
    )
    .then(() => pruneHostMergedBranches())
    .then(
      (pruned) => {
        if (pruned.length > 0) process.stderr.write(`merged_branches_pruned ${pruned.length}\n`);
      },
      () => process.stderr.write("merged_branches_prune_failed\n"),
    )
    // Last, the words of work nothing touched for 30 days, away from the turn ends that keep words.
    .then(() => removeOldWorkWords(Date.now()))
    .then(
      (removed) => {
        if (removed > 0) process.stderr.write(`work_words_removed ${removed}\n`);
      },
      () => process.stderr.write("work_words_removal_failed\n"),
    );
  void cleanup;
  const end = await server.serve(process.stdin);
  if (server.usage.dropped > 0)
    process.stderr.write(`core_link_turn_usage_dropped ${server.usage.dropped}\n`);
  if (end === "message_invalid") {
    process.stderr.write("core_link_message_invalid\n");
    return 1;
  }
  return 0;
}
