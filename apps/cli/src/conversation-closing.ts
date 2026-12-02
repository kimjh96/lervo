// Closing a finished sub-conversation (ADR-0700): what is checked before anything is removed and
// once more right before each worktree goes, what is recorded of it, and where the records of a
// removed conversation go. What cannot be checked is kept.
import type { ConversationKeptReasonV1 } from "@lervo/application-contract";
import { partyKey, sha256, type WorkAgent, type WorkLedger } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import {
  conversationCleanupReportPath,
  forgetKept,
  recordClosing,
  recordKept,
  recordNotClosed,
  type RemovedWorktree,
} from "./conversation-cleanup-report.js";
import {
  conversationParties,
  conversationWorkFinished,
  moveWorkOf,
  readWork,
  retireParties,
} from "./conversation-work.js";
import { worktreeLoss } from "./conversation-worktree-losses.js";
import {
  hostedConversationProfilesPath,
  ownerConversationTitle,
} from "./hosted-conversation-profiles.js";
import {
  hostedLaunchRecordsPath,
  roomSessionRecords,
  type HostedLaunchRecord,
} from "./hosted-launch-records.js";
import { WORKSTREAM_FILE } from "./rebuildable-files.js";
import { runGit } from "./workspace-base-git.js";
import { workstreamTitle } from "./workstream-title.js";

/** What removing a hosted workspace does for the work of its conversation. */
export interface ConversationClosingEffects {
  /** Refuses with `conversation_not_finished` unless it is a sub-conversation whose work ended. */
  assertFinished(root: string, launch: HostedLaunchRecord): Promise<void>;
  /** What removing the worktree could lose now, or null. */
  loss(root: string, worktree: string): Promise<ConversationKeptReasonV1 | null>;
  title(launch: HostedLaunchRecord, worktree: string | null): Promise<string>;
  kept(
    launch: HostedLaunchRecord,
    kept: { path: string; title: string; reason: ConversationKeptReasonV1 },
  ): Promise<void>;
  /** The conversation is not finished, so nothing keeps it. */
  notKept(launch: HostedLaunchRecord): Promise<void>;
  /**
   * Records what brings the worktree back, before it is removed, and keeps its commit and its
   * workstream in Git for as long. Refuses when that cannot be done.
   */
  closing(
    launch: HostedLaunchRecord,
    closing: { root: string; title: string; worktree: string },
  ): Promise<{ undo(): Promise<void> }>;
  /** The whole conversation is closed. */
  closed(launch: HostedLaunchRecord): Promise<void>;
  /** Hands the removed conversation's records on, and forgets that it was kept. */
  leave(root: string, workspaceId: string): Promise<void>;
}

/** The branch the worktree has checked out, or null on a detached `HEAD`. */
const branchOf = (worktree: string) =>
  runGit(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => null);

/** What brings the worktree back, its commit and its workstream held by refs of their own. */
async function keepInGit(
  root: string,
  workspaceId: string,
  worktree: string,
): Promise<RemovedWorktree> {
  const head = await runGit(worktree, ["rev-parse", "HEAD"]);
  const name = sha256(worktree).slice("sha256:".length, "sha256:".length + 16);
  const base = `refs/lervo/closed/${workspaceId}/${name}`;
  await runGit(root, ["update-ref", `${base}/head`, head]);
  const workstream = await runGit(worktree, ["hash-object", "-w", "--", WORKSTREAM_FILE]).catch(
    () => null,
  );
  if (workstream !== null) await runGit(root, ["update-ref", `${base}/workstream`, workstream]);
  return {
    repositoryRoot: root,
    path: worktree,
    branch: await branchOf(worktree),
    head,
    headRef: `${base}/head`,
    workstreamRef: workstream === null ? null : `${base}/workstream`,
  };
}

async function forgetInGit(worktrees: readonly RemovedWorktree[]): Promise<void> {
  for (const { repositoryRoot, headRef, workstreamRef } of worktrees)
    for (const ref of [headRef, workstreamRef])
      if (ref !== null)
        await runGit(repositoryRoot, ["update-ref", "-d", ref]).catch(() => undefined);
}

/** Everyone of the conversation, with its lead, as its sessions and the records name them. */
async function partiesOf(ledger: WorkLedger, path: string, workspaceId: string) {
  const sessions = await roomSessionRecords(path, workspaceId);
  const agent = (agentId: string): WorkAgent => ({ kind: "agent", agentId, workspaceId });
  const named = conversationParties(ledger, workspaceId);
  const known = new Map(
    [
      ...sessions.flatMap(({ agentId }) => (agentId === undefined ? [] : [agent(agentId)])),
      ...named,
    ]
      // Only who a record names has anything to hand on.
      .filter((party) => named.some((item) => partyKey(item) === partyKey(party)))
      .map((party) => [partyKey(party), party]),
  );
  // Without a lead on record, whoever is removed leads itself, so nothing is left to it.
  const lead = sessions[0]?.agentId;
  return [...known.values()].map((party) => ({
    party,
    lead: lead === undefined ? party : agent(lead),
  }));
}

export function conversationClosingEffects(
  environment: NodeJS.ProcessEnv = process.env,
): ConversationClosingEffects {
  const records = hostedLaunchRecordsPath(environment);
  const report = conversationCleanupReportPath(environment);
  return {
    async assertFinished(root, launch) {
      const { workspaceId } = launch;
      const refuse = (message: string): never => {
        throw new CommandFailure("conversation_not_finished", message, { workspaceId });
      };
      if (launch.parent === undefined)
        refuse("The owner opened this conversation, so only the owner closes it.");
      const ledger = await readWork(root).catch(() =>
        refuse("Lervo could not read the work records, so it closes nothing."),
      );
      if (!conversationWorkFinished(ledger, workspaceId))
        refuse("The conversation has open work, or never had any recorded.");
    },
    loss: worktreeLoss,
    async title(launch, worktree) {
      const profiles = hostedConversationProfilesPath(environment);
      return (
        (await ownerConversationTitle(profiles, launch.workspaceId)) ??
        (worktree === null ? null : await workstreamTitle(worktree).catch(() => null)) ??
        launch.branch
      );
    },
    async kept(launch, kept) {
      const { workspaceId, projectId } = launch;
      await recordKept(report, { workspaceId, projectId, ...kept }, new Date());
    },
    notKept: (launch) => forgetKept(report, launch.workspaceId),
    async closing(launch, { root, title, worktree }) {
      const { workspaceId, projectId } = launch;
      const removed = await keepInGit(root, workspaceId, worktree);
      const { written, dropped } = await recordClosing(
        report,
        { workspaceId, projectId, title },
        removed,
        new Date(),
      );
      if (written === "unreadable") {
        await forgetInGit([removed]);
        throw new CommandFailure(
          "conversation_not_recorded",
          "Lervo cannot record what it closes, so it closes nothing.",
          { workspaceId },
        );
      }
      await forgetInGit(dropped);
      return {
        async undo() {
          await recordNotClosed(report, workspaceId, worktree);
          await forgetInGit([removed]);
        },
      };
    },
    closed: (launch) => forgetKept(report, launch.workspaceId),
    async leave(root, workspaceId) {
      await forgetKept(report, workspaceId).catch(() => undefined);
      const sessions = await partiesOf(await readWork(root), records, workspaceId);
      if (sessions.length === 0) return;
      const move = () => moveWorkOf(root, (ledger) => retireParties(ledger, sessions), new Date());
      // Once more when another process held the store.
      await move().catch(move);
    },
  };
}
