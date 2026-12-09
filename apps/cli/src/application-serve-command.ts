import { rememberRepositorySnapshotCaches } from "@lervo/orchestrator";

import { cliCommandCatalog } from "./cli-command-catalog.js";
import { CommandFailure } from "./command-error-output.js";
import { dropWritesToClosedPipes } from "./core-link-pipes.js";
import { type CoreLinkHandlers, CoreLinkServer } from "./core-link-server.js";
import { createHostedStreamDecoder, listHostedProviders } from "./hosted-session-adapters.js";
import { runCoreLinkAgentCommand } from "./core-link-agent-commands.js";
import { watchListChanges } from "./core-link-list-changes.js";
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
import { reconcileExitedSession } from "./conversation-turn-reconciliation.js";
import { residentTurnChecks } from "./turn-check-resident.js";
import { turnCheckWaitsPath } from "./turn-check-waits.js";
import { recordHostedSessionExit } from "./hosted-session-exit.js";
import { retireHostedWorkspace } from "./hosted-workspace-retire.js";
import { hostedWorkspaceRetireEffects } from "./hosted-workspace-retire-effects.js";
import { hostLeftWorktreeRetry, retryLeftWorktrees } from "./left-worktree-retry.js";
import { pruneHostMergedBranches } from "./merged-branch-prune.js";
import { withLervoCall } from "./lervo-command-detail.js";
import { summarizeWorkspaceTurns } from "./turn-summary-service.js";
import { joinWorkspaceRoom, routeRoomTurn } from "./workspace-room.js";
import { restoreRetiredWorkspace } from "./workspace-restore.js";
import { workspaceRestoreEffects } from "./workspace-restore-effects.js";
import { loadRoomContext } from "./room-context.js";
import { readCrossedRelations } from "./room-crossed-relation.js";
import { roomAnswers } from "./room-answers.js";
import { readWork } from "./work-read.js";
import { keepOwnerWords, settleOwnerWords } from "./owner-words.js";
import { residentWorkLink } from "./work-link-resident.js";
import { KeptNotices, keptNoticesPath } from "./work-notices-kept.js";
import { notingJoinFailures, RoomJoinFailures } from "./room-join-failures.js";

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
  openWorkspace: (workspaceId, mode) => openWorkspace(workspaceId, mode),
  createDecoder: createHostedStreamDecoder,
  readTranscript: (workspaceId, offset, limit) => transcripts.read(workspaceId, offset, limit),
  retireWorkspace: (workspaceId, options) =>
    retireHostedWorkspace(workspaceId, hostedWorkspaceRetireEffects(), options),
  restoreWorkspace: (workspaceId) =>
    restoreRetiredWorkspace(workspaceId, workspaceRestoreEffects()),
  recordSessionExit: async (sessionId, exitCode) => {
    try {
      return await recordHostedSessionExit(sessionId, exitCode);
    } finally {
      // A crash runs no `Stop`, so the lead's exit reconciles its conversation's claims.
      await reconcileExitedSession(sessionId);
    }
  },
  summarizeTurns: (arguments_) => summarizeWorkspaceTurns(arguments_),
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
  // The usage text lives in the entrypoint, which is fully loaded once a command runs.
  const { cliUsage } = await import("./main.js");
  const commands = new Set(
    cliCommandCatalog(cliUsage).map((command) => command.slice("lervo ".length)),
  );
  // A refused join keeps its stage and cause for the call's delivery report (pli_4754061d).
  const joinFailures = new RoomJoinFailures();
  const handlers: CoreLinkHandlers = {
    ...coreLinkHandlers,
    joinRoom: notingJoinFailures(joinWorkspaceRoom, joinFailures),
    annotate: (content) => withLervoCall(content, commands),
    keepOwnerWords,
    settleOwnerWords,
    turnChecks: residentTurnChecks(turnCheckWaitsPath()),
    keptNotices: new KeptNotices(keptNoticesPath(), (message) => {
      process.stderr.write(`${message}\n`);
    }),
    workLink: (notice) =>
      residentWorkLink(
        (message) => {
          process.stderr.write(`${message}\n`);
        },
        notice,
        joinFailures,
      ),
    // Only the resident process watches: it lives as long as its session host listens.
    watchListChanges: (report) => watchListChanges(report),
  };
  const server = new CoreLinkServer(handlers, (line) => {
    process.stdout.write(`${line}\n`);
  });
  // Once per start, what earlier closes left is closed again by the same rules (ADR-0703).
  const close = (workspaceId: string) =>
    retireHostedWorkspace(workspaceId, hostedWorkspaceRetireEffects(), {
      finished: true,
      again: true,
    });
  // Then Lervo's branches whose work landed go, with what brings each back.
  const cleanup = retryLeftWorktrees(hostLeftWorktreeRetry(close))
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
