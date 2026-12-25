// `lervo workspace start` as a service, for the CLI and the resident process alike, and the
// launch records and workspace lookup that `open` and room launches share with it.
import { randomBytes, randomUUID } from "node:crypto";
import { basename, resolve } from "node:path";

import {
  type HostedConversationMode,
  type HostedSessionAdapter,
  preferredConversationMode,
} from "@lervo/adapter-contract";
import {
  defaultRepositoryRegistryPath,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import { CommandFailure } from "./command-error-output.js";
import {
  hostedLaunchRecordsPath,
  hostedLaunchSessions,
  latestHostedLaunch,
  recordHostedLaunch,
  type HostedLaunchRecord,
} from "./hosted-launch-records.js";
import {
  recordHostedSessionEvents,
  type HostedSessionEvent,
  type HostedSessionEventOutcome,
} from "./hosted-session-events.js";
import {
  hostedSessionHooks,
  hostedSessionSettingsDirectory,
  pruneHostedSessionSettings,
  writeHostedSessionSettings,
} from "./hosted-session-settings.js";
import { defaultHostedProvider, resolveHostedSessionAdapter } from "./hosted-session-adapters.js";
import { reportClaimHandlerSkip, writeClaimHandler } from "./claim-handler-settings.js";
import { hostedTerminalHooks } from "./hosted-terminal-hooks.js";
import { workChangesOf } from "./launch-work-changes.js";
import { prefetchTerminalPromptContext } from "./terminal-knowledge-snapshot.js";
import { chooseWorkspaceBase, gitWorkspaceBase } from "./workspace-base.js";
import { runGit } from "./workspace-base-git.js";
import { insideRepository, invalidWorkspacesHome, workspacesHome } from "./workspaces-home.js";
import {
  startWorkspace,
  type WorkspacePlacement,
  type WorkspaceStartResult,
} from "./workspace-start.js";
import { restoreRetiredChanges } from "./retired-workspace-changes.js";
import { coordinateConversationWorkspace } from "./workspace-coordination.js";
import { bindConversationWorkstream } from "./workstream-conversation-scope.js";
import { conversationCoordinationPorts } from "./workspace-coordination-effects.js";
import { agentLaunchModel } from "./agent-launch-model.js";
import { resolveParticipants } from "./workspace-participants.js";
import { planSessionPrompt } from "./hosted-session-prompt.js";
import {
  defaultBranchCommit,
  gitWorkspaceEffects,
  startWorkstreamIn,
} from "./workspace-start-effects.js";
import { absentWorktree, foreignWorktreeFailure, worktreeOfRecord } from "./workspace-worktree.js";

function hex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

/** The requested mode, or `undefined` when none was requested and the provider's preference applies. */
export function parseConversationMode(value: unknown): HostedConversationMode | undefined {
  if (value === undefined || value === "native" || value === "cli") return value;
  throw new CommandFailure("launch_intent_invalid", "The mode must be native or cli.");
}

export async function registeredRepository(projectId: string) {
  return resolveRegisteredRepository({ registryPath: defaultRepositoryRegistryPath(), projectId });
}

/**
 * Records the launch, with how far the repository's work records go, and drops the settings files
 * of sessions that no record keeps.
 */
export async function recordLaunch(
  record: HostedLaunchRecord,
  repositoryRoot?: string,
): Promise<void> {
  const path = hostedLaunchRecordsPath();
  // A record copied from an earlier launch carries that launch's count, which is not this one's.
  const { workChanges: _earlier, ...launched } = record;
  const changes = repositoryRoot === undefined ? null : await workChangesOf(repositoryRoot);
  await recordHostedLaunch(
    path,
    changes === null ? launched : { ...launched, workChanges: changes },
  );
  await pruneHostedSessionSettings(
    hostedSessionSettingsDirectory(),
    await hostedLaunchSessions(path),
  );
}

/** Records hosted session events in the registered repository; a failure never stops a launch. */
export async function recordEvents(
  repositoryRoot: string,
  events: readonly HostedSessionEvent[],
): Promise<HostedSessionEventOutcome | "unavailable"> {
  try {
    return await recordHostedSessionEvents(repositoryRoot, events);
  } catch {
    return "unavailable";
  }
}

export interface WorkspaceStartOptions {
  readonly instruction: string;
  readonly repository: string;
  readonly provider?: string;
  readonly mode?: HostedConversationMode;
  readonly model?: string;
  /** Agent IDs of the project's team; the first one's session writes. */
  readonly participants?: unknown;
  /** The conversation's title, instead of the instruction's first line. */
  readonly title?: string;
  /**
   * The team agent that started the conversation (Lervo ADE rooms, slice 2): its lead, or the
   * teammate that handed it to the lead (ADR-0657).
   */
  readonly startedBy?: string;
  /** The conversation the workspace is a member workspace of (ADR-0661). */
  readonly room?: string;
  /** The conversation this one is a sub-conversation of (ADR-0666). */
  readonly parent?: string;
  /**
   * Whether the session host answers the agents' questions with choices. A provider that cannot
   * ask through its stream, or a conversation in the terminal, asks in prose.
   */
  readonly questions?: boolean;
  /**
   * A retired workspace's kept changes (`workspace.restore`): the workspace starts at the kept
   * commit's parent instead of the default branch, and its worktree gets the kept tree back as
   * uncommitted changes before its workstream starts.
   */
  readonly restore?: { readonly commit: string; readonly parent: string };
}

/** Provisions the worktree, then puts the kept changes back in it when the start restores. */
function provisionWith(
  git: ReturnType<typeof gitWorkspaceEffects>,
  restore: WorkspaceStartOptions["restore"],
) {
  if (restore === undefined) return git.provisionWorkspace;
  return async (placement: WorkspacePlacement) => {
    await git.provisionWorkspace(placement);
    await restoreRetiredChanges(placement.workspacePath, restore.commit);
  };
}

/**
 * The commit new work starts from. A repository with no commit yet fails as
 * `repository_has_no_commit`, since a workspace is a worktree of a commit.
 */
async function baseCommitOf(root: string): Promise<string> {
  try {
    return await defaultBranchCommit(root);
  } catch (error) {
    const any = await runGit(root, ["rev-list", "-n", "1", "--all"]).catch(() => "unknown");
    if (any === "")
      throw new CommandFailure(
        "repository_has_no_commit",
        "The project has no commit yet. Commit its files, then start work.",
      );
    throw error;
  }
}

/** Creates the workspace and prepares its hosted launch; failures are `CommandFailure`s. */
export async function startWorkspaceFromInstruction(
  options: WorkspaceStartOptions,
): Promise<WorkspaceStartResult> {
  const repository = await registeredRepository(options.repository);
  const adapter = await resolveHostedSessionAdapter(options.provider ?? defaultHostedProvider);
  // The repository's folder under the home is where its workspaces go; it must lie outside every
  // repository, the owner's checkouts included, before anything changes.
  const home = workspacesHome();
  if (await insideRepository(resolve(home, basename(repository.repositoryRoot))))
    throw invalidWorkspacesHome(
      "Workspaces would land inside a Git repository. Set LERVO_WORKSPACES_HOME to a folder outside every repository.",
    );
  const participants = await resolveParticipants(repository.repositoryRoot, options.participants);
  // The agent that starts a conversation is an active teammate as well (ADR-0657).
  if (options.startedBy !== undefined)
    await resolveParticipants(repository.repositoryRoot, [options.startedBy]);
  // The writing agent's model and effort, unless the request named a model.
  const chosen =
    options.model === undefined
      ? await agentLaunchModel(repository.repositoryRoot, participants?.agentId, adapter)
      : { model: options.model };
  const sessionId = randomUUID();
  const hooks = hostedSessionHooks(adapter, sessionId);
  const mode = options.mode ?? preferredConversationMode(adapter.capabilities);
  const questions = options.questions === true && adapter.capabilities.questions;
  const git = gitWorkspaceEffects();
  return startWorkspace(
    {
      instruction: options.instruction,
      mode,
      ...(questions ? { questions } : {}),
      repositoryRoot: repository.repositoryRoot,
      projectId: repository.projectId,
      baseCommit: options.restore?.parent ?? (await baseCommitOf(repository.repositoryRoot)),
      workspaceId: `wsp_${hex(12)}`,
      sessionId,
      suffix: hex(3),
      ...chosen,
      ...(hooks === undefined ? {} : { hooks }),
      ...(participants === undefined ? {} : { participants }),
      ...(options.title === undefined ? {} : { title: options.title }),
      ...(options.startedBy === undefined ? {} : { startedBy: options.startedBy }),
      ...(options.room === undefined ? {} : { room: options.room }),
      ...(options.parent === undefined ? {} : { parent: options.parent }),
    },
    {
      adapter,
      // New work starts from the fetched upstream tip, never the owner's possibly stale checkout;
      // restored work starts where its kept changes were made.
      ...(options.restore === undefined
        ? {
            chooseBase: (fallback: string) =>
              chooseWorkspaceBase(gitWorkspaceBase(repository.repositoryRoot), fallback),
          }
        : {}),
      // Every hosted session is a Lervo session, even in a worktree without project hooks.
      terminalHooks: (workspacePath) => hostedTerminalHooks(adapter, workspacePath),
      // Its first prompt must record turn evidence, which needs a repository snapshot in time.
      // The knowledge snapshot of the same bytes is the prompt's next per-checkout cache.
      // The worktree's file hashes, and the repository's knowledge snapshot if none is cached.
      warmRepositorySnapshot: prefetchTerminalPromptContext,
      ...git,
      provisionWorkspace: provisionWith(git, options.restore),
      startWorkstream: startWorkstreamIn,
      recordLaunch: (record) => recordLaunch(record, repository.repositoryRoot),
      writeSettings: writeHostedSessionSettings,
      // ADR-0728: the session block, built in the new worktree from the current rules.
      sessionPrompt: (workspacePath) =>
        planSessionPrompt({
          adapter,
          sessionId,
          workingDirectory: workspacePath,
          repositoryRoot: repository.repositoryRoot,
          room: { projectId: repository.projectId, readOnly: false },
          ...(participants === undefined ? {} : { agentId: participants.agentId }),
        }),
      recordEvents: (events) => recordEvents(repository.repositoryRoot, events),
      coordinate: async (request) => {
        const coordination = await coordinateConversationWorkspace(
          request,
          conversationCoordinationPorts(git.provisionedMarker),
        );
        // Every session in the worktree then claims its writes, hosted or the owner's terminal.
        // Its workspace record exists only now, after the workstream started, so the conversation
        // binds here; it then keeps its workstream even on a branch it switches to before the
        // first prompt selects anything.
        if (coordination.status === "active") {
          reportClaimHandlerSkip(
            request.workspacePath,
            await writeClaimHandler(request.workspacePath, request.provider),
          );
          await bindConversationWorkstream(
            request.repositoryRoot,
            request.conversationId,
            request.workstreamId,
          );
        }
        return coordination;
      },
      now: () => new Date(),
    },
  );
}

/** A workspace's latest hosted launch, its worktree, and its provider's adapter. */
export async function locateWorkspaceSession(workspaceId: string) {
  const path = hostedLaunchRecordsPath();
  const previous = await latestHostedLaunch(path, workspaceId);
  if (previous === null)
    throw new CommandFailure("workspace_not_found", "No hosted launch exists for the workspace.");
  const repository = await registeredRepository(previous.projectId);
  const workingDirectory = await worktreeOfRecord(repository.repositoryRoot, previous);
  if (workingDirectory === null) {
    // A directory the repository does not list is not a worktree that is gone: say so.
    if ((await absentWorktree(repository.repositoryRoot, previous)) === "foreign")
      throw foreignWorktreeFailure(repository.repositoryRoot, previous);
    throw new CommandFailure("workspace_not_found", "The workspace's worktree no longer exists.");
  }
  const adapter: HostedSessionAdapter = await resolveHostedSessionAdapter(previous.provider);
  return { path, previous, workingDirectory, adapter, repositoryRoot: repository.repositoryRoot };
}
