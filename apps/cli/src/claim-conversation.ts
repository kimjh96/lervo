// The conversation a session's write claims for (Lervo ADE coordination, "Where the handler
// runs"): the lead's hosted launch record names it, and a session without one, such as the owner's
// own terminal, finds it from the worktree's newest workspace record.
import { realpath } from "node:fs/promises";

import {
  isConversationWorkspace,
  listLiveWorkspaces,
  newestCheckoutWorkspace,
  newestConversationWorkspace,
  type AgentWorkspace,
} from "@lervo/agent-workforce";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import { claimCheckoutRoots } from "./claim-checkout-roots.js";
import { checkoutPathDigests } from "./checkout-path-digests.js";
import { coordinationGateOpen } from "./coordination-gate.js";
import {
  hostedLaunchRecordsPath,
  latestHostedLaunchOfSession,
  type HostedLaunchRecord,
} from "./hosted-launch-records.js";
import { terminalWriterSessionId } from "./terminal-workspace-boundary.js";
import type { TerminalRoots } from "./terminal-roots.js";
import type { WritingSession } from "./claim-contract.js";

/** A conversation whose coordination is active, as one session's write claims for it. */
export interface ClaimingConversation extends WritingSession {
  /** The conversation's workspace ID, which every generation of its checkout shares. */
  readonly workspaceId: string;
  /** The lead, whose lease the conversation's claims widen. */
  readonly agentId: string;
  readonly provider: TerminalIntegrationProvider;
  /** The registered repository: its coordination home, event store, and open-turn markers. */
  readonly repositoryRoot: string;
  /** The real path of the conversation's worktree. */
  readonly worktree: string;
  /** The conversation assignment of the checkout's newest generation. */
  readonly assignmentId: string;
  /**
   * The lead session's writer session, or null for a session without a launch record, which
   * claims under the writer session of the conversation's lease, as the lead's session does.
   */
  readonly writerSessionId: string | null;
}

/**
 * What finding the conversation reads; each is replaced in tests. Null says that what was looked for
 * is not there. A read that failed throws, so no caller takes it for a session without a
 * conversation (ADR-0981).
 */
export interface ClaimingConversationPorts {
  /** Whether the coordination gate is open for the repository (`coordinationGateOpen`). */
  coordinationEnabled(repositoryRoot: string): Promise<boolean>;
  launchOfSession(providerSessionId: string): Promise<HostedLaunchRecord | null>;
  /** Null when this host registers no such project. */
  registeredRoot(projectId: string): Promise<string | null>;
  /** Null when no Lervo project contains the directory. */
  terminalRoots(workingDirectory: string): Promise<TerminalRoots | null>;
  workspaces(repositoryRoot: string): Promise<AgentWorkspace[]>;
}

export const defaultClaimingConversationPorts: ClaimingConversationPorts = {
  coordinationEnabled: (repositoryRoot) => coordinationGateOpen(repositoryRoot, process.env),
  launchOfSession: (providerSessionId) =>
    latestHostedLaunchOfSession(hostedLaunchRecordsPath(), providerSessionId),
  // Only where the project is, so a manifest that changed since registration does not matter here.
  registeredRoot: async (projectId) =>
    (await listRegisteredRepositories(defaultRepositoryRegistryPath())).find(
      (registration) => registration.projectId === projectId,
    )?.repositoryRoot ?? null,
  terminalRoots: claimCheckoutRoots,
  workspaces: (repositoryRoot) => listLiveWorkspaces(repositoryRoot),
};

async function claiming(
  workspace: AgentWorkspace | null,
  found: Omit<ClaimingConversation, "worktree" | "assignmentId" | "workspaceId" | "agentId"> & {
    readonly agentId?: string;
  },
): Promise<ClaimingConversation | null> {
  if (
    workspace === null ||
    !isConversationWorkspace(workspace) ||
    workspace.ownerWorkspacePath === undefined
  )
    return null;
  return {
    ...found,
    workspaceId: workspace.conversationId!,
    agentId: found.agentId ?? workspace.agentId,
    worktree: await realpath(workspace.ownerWorkspacePath).catch(
      () => workspace.ownerWorkspacePath!,
    ),
    assignmentId: workspace.assignmentId,
  };
}

/**
 * The conversation a session's write claims for, or null when the session claims nothing: the
 * session is a joined agent's, which reads, or a hosted launch without an agent; the repository's
 * coordination gate is closed; or no conversation workspace record speaks for it, as below schema
 * 16. A session without a launch record finds the conversation from its checkout, and a main
 * checkout has none, so it spawns no Git and stays cheap on every write tool call. It throws when
 * a read failed, which leaves unknown whether the session has a conversation.
 */
export async function findClaimingConversation(
  input: {
    readonly provider: TerminalIntegrationProvider;
    readonly providerSessionId: string;
    readonly workingDirectory: string;
  },
  ports: ClaimingConversationPorts = defaultClaimingConversationPorts,
): Promise<ClaimingConversation | null> {
  const launch = await ports.launchOfSession(input.providerSessionId);
  if (launch !== null) {
    if (launch.access === "read" || launch.agentId === undefined) return null;
    const repositoryRoot = await ports.registeredRoot(launch.projectId);
    if (repositoryRoot === null || !(await ports.coordinationEnabled(repositoryRoot))) return null;
    const workspace = newestConversationWorkspace(
      await ports.workspaces(repositoryRoot),
      launch.workspaceId,
    );
    return claiming(workspace, {
      agentId: launch.agentId,
      provider: input.provider,
      repositoryRoot,
      writerSessionId: terminalWriterSessionId(input.provider, input.providerSessionId),
    });
  }
  const roots = await ports.terminalRoots(input.workingDirectory);
  if (
    roots === null ||
    roots.reason !== "linked_worktree" ||
    !(await ports.coordinationEnabled(roots.evidenceRoot))
  )
    return null;
  const workspace = newestCheckoutWorkspace(
    await ports.workspaces(roots.evidenceRoot),
    await checkoutPathDigests(roots.executionRoot),
  );
  return claiming(workspace, {
    provider: input.provider,
    repositoryRoot: roots.evidenceRoot,
    writerSessionId: null,
  });
}

/**
 * The writer session a claim widens the conversation's lease with. A live lease of the lead,
 * whichever of the lead's sessions holds it, is the lead's own, so its writer session is kept and
 * two live sessions never trade the lease. A session without a launch record does the same. Only
 * an expired lease, which the claim then reacquires, takes the claiming session's own writer.
 */
export function claimWriterSessionId(
  conversation: Pick<ClaimingConversation, "agentId" | "writerSessionId">,
  lease: {
    readonly agentId: string;
    readonly sessionId: string;
    readonly expiresAt: string;
  } | null,
  now: Date,
): string {
  if (
    lease !== null &&
    lease.agentId === conversation.agentId &&
    Date.parse(lease.expiresAt) > now.getTime()
  )
    return lease.sessionId;
  return conversation.writerSessionId ?? lease?.sessionId ?? "";
}
