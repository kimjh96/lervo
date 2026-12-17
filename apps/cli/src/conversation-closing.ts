// Closing a finished sub-conversation (ADR-0700, ADR-0703): what is checked before anything is
// removed and once more right before each worktree goes, what is recorded of it, and where the
// records of a removed conversation go. What cannot be checked is kept.
import { rm, rmdir } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import type { ConversationKeptReasonV1 } from "@lervo/application-contract";
import { partyKey, sha256, type WorkAgent, type WorkLedger } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import {
  closedWorktreeFilesDirectory,
  conversationCleanupReportPath,
  forgetOpen,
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
import { carryLervoFiles, LervoFilesNotCarried } from "./conversation-worktree-lervo-files.js";
import {
  type WorktreeCheck,
  worktreeState,
  type WorktreeState,
} from "./conversation-worktree-state.js";
import {
  hostedConversationProfilesPath,
  ownerConversationTitle,
} from "./hosted-conversation-profiles.js";
import { hostedLaunchRecordsPath, type HostedLaunchRecord } from "./hosted-launch-records.js";
import { roomSessionRecords } from "./hosted-launch-conversations.js";
import { runGit } from "./workspace-base-git.js";
import { workstreamTitle } from "./workstream-title.js";

export interface KeptWorktree {
  readonly path: string;
  readonly title: string;
  /** Whether the conversation closed and only this worktree was left. */
  readonly closed: boolean;
  readonly reason: ConversationKeptReasonV1;
}

/** What removing a hosted workspace does for the work of its conversation. */
export interface ConversationClosingEffects {
  /** Refuses with `conversation_not_finished` unless it is a sub-conversation whose work ended. */
  assertFinished(root: string, launch: HostedLaunchRecord): Promise<void>;
  /** What becomes of the worktree as it is now. */
  state(worktree: string, check?: WorktreeCheck): Promise<WorktreeState>;
  title(launch: HostedLaunchRecord, worktree: string | null): Promise<string>;
  /** Lists why the conversation stays open, or that a worktree was left when it closed. */
  kept(launch: HostedLaunchRecord, kept: KeptWorktree): Promise<void>;
  /** Nothing keeps the conversation open any more: it closed, or it has work again. */
  notOpen(launch: HostedLaunchRecord): Promise<void>;
  /**
   * Records what brings the worktree back, before it is removed, and keeps its commit in Git for as
   * long, with `commits` only its reflog reaches; then carries Lervo's own files at `carry` out of
   * it. Refuses when that cannot be done: `conversation_not_recorded`, or `lervo_files_not_carried`
   * with everything put back.
   */
  closing(
    launch: HostedLaunchRecord,
    closing: {
      root: string;
      title: string;
      worktree: string;
      carry: readonly string[];
      commits: readonly string[];
    },
  ): Promise<{ undo(): Promise<void> }>;
  /** Hands the removed conversation's records on, and forgets that it was kept. */
  leave(root: string, workspaceId: string): Promise<void>;
}

/** The branch the worktree has checked out, or null on a detached `HEAD`. */
const branchOf = (worktree: string) =>
  runGit(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => null);

/**
 * What brings the worktree back: its commit held by a ref of its own, each commit only its reflog
 * reaches held by a ref beside it, and where Lervo's own files of it go when there are any.
 */
async function keepInGit(
  root: string,
  {
    workspaceId,
    worktree,
    commits,
  }: { workspaceId: string; worktree: string; commits: readonly string[] },
  files: string | undefined,
): Promise<RemovedWorktree> {
  const head = await runGit(worktree, ["rev-parse", "HEAD"]);
  const name = sha256(worktree).slice("sha256:".length, "sha256:".length + 16);
  const headRef = `refs/lervo/closed/${workspaceId}/${name}`;
  const commitRefs = commits.map((_, index) => `${headRef}-reflog-${index + 1}`);
  const updates = [
    [headRef, head],
    ...commits.map((commit, index) => [commitRefs[index]!, commit]),
  ];
  const written: string[] = [];
  try {
    for (const [ref, commit] of updates) {
      await runGit(root, ["update-ref", ref!, commit!]);
      written.push(ref!);
    }
  } catch (error) {
    // Every ref is written, or none.
    for (const ref of written) await runGit(root, ["update-ref", "-d", ref]).catch(() => undefined);
    throw error;
  }
  // An earlier close of the same worktree may have kept more.
  const listed = await runGit(root, [
    "for-each-ref",
    "--format=%(refname)",
    `${headRef}-reflog-*`,
  ]).catch(() => "");
  for (const ref of listed.split("\n").filter((line) => line !== ""))
    if (!commitRefs.includes(ref))
      await runGit(root, ["update-ref", "-d", ref]).catch(() => undefined);
  return {
    repositoryRoot: root,
    path: worktree,
    branch: await branchOf(worktree),
    head,
    headRef,
    ...(commitRefs.length === 0 ? {} : { commitRefs }),
    ...(files === undefined ? {} : { lervoFiles: resolve(files, workspaceId, name) }),
  };
}

/** Lets go of the refs that kept a removed worktree's commits. */
async function forgetRefs({ repositoryRoot, headRef, commitRefs = [] }: RemovedWorktree) {
  for (const ref of [headRef, ...commitRefs])
    await runGit(repositoryRoot, ["update-ref", "-d", ref]).catch(() => undefined);
}

/**
 * Deletes Lervo's files carried out of a removed worktree, only from where a close puts them,
 * `<files>/<workspace>/<worktree>`, whatever the report says.
 */
async function forgetFiles(files: string, { lervoFiles }: RemovedWorktree): Promise<void> {
  if (lervoFiles === undefined) return;
  const parts = relative(files, lervoFiles).split(sep);
  if (isAbsolute(lervoFiles) === false || parts.length !== 2) return;
  if (parts.some((part) => part === "" || part === "." || part === "..")) return;
  await rm(lervoFiles, { recursive: true, force: true }).catch(() => undefined);
  // The conversation's directory goes with its last worktree, and only when nothing is in it.
  await rmdir(dirname(lervoFiles)).catch(() => undefined);
}

/** Lets go of what brought removed worktrees back: their refs, and Lervo's files of them. */
async function forgetClosed(files: string, worktrees: readonly RemovedWorktree[]): Promise<void> {
  for (const worktree of worktrees) {
    await forgetRefs(worktree);
    await forgetFiles(files, worktree);
  }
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
  const files = closedWorktreeFilesDirectory(environment);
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
    state: worktreeState,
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
      const entry = { workspaceId, projectId, ...kept };
      if ((await recordKept(report, entry, new Date())) === "unreadable")
        throw new CommandFailure(
          "conversation_not_recorded",
          "Lervo cannot record what it closes, so it closes nothing.",
          { workspaceId },
        );
    },
    notOpen: (launch) => forgetOpen(report, launch.workspaceId),
    async closing(launch, { root, title, worktree, carry, commits }) {
      const { workspaceId, projectId } = launch;
      const kept = carry.length > 0 ? files : undefined;
      const removed = await keepInGit(root, { workspaceId, worktree, commits }, kept);
      const { written, dropped } = await recordClosing(
        report,
        { workspaceId, projectId, title },
        removed,
        new Date(),
      );
      if (written === "unreadable") {
        await forgetClosed(files, [removed]);
        throw new CommandFailure(
          "conversation_not_recorded",
          "Lervo cannot record what it closes, so it closes nothing.",
          { workspaceId },
        );
      }
      // A record past its days may name what this close just made, when it closes the same worktree.
      await forgetClosed(
        files,
        dropped.filter((entry) => entry.headRef !== removed.headRef),
      );
      const forget = async () => {
        await recordNotClosed(report, workspaceId, worktree);
        await forgetClosed(files, [removed]);
      };
      const { lervoFiles } = removed;
      const carried =
        lervoFiles === undefined
          ? null
          : await carryLervoFiles(worktree, carry, lervoFiles).catch(async (error: unknown) => {
              const broughtBack = error instanceof LervoFilesNotCarried && error.broughtBack;
              if (broughtBack) await forget();
              else {
                // The worktree stays, so nothing says it went. A file that did not go back stays
                // where it went, and nothing deletes it.
                await recordNotClosed(report, workspaceId, worktree);
                await forgetRefs(removed);
              }
              throw new CommandFailure(
                "lervo_files_not_carried",
                "Lervo could not move its own files out of the worktree, so it left the worktree.",
                { workspaceId, path: worktree, ...(broughtBack ? {} : { kept: lervoFiles }) },
              );
            });
      return {
        async undo() {
          await carried?.bringBack();
          await forget();
        },
      };
    },
    async leave(root, workspaceId) {
      // Whoever removed it, nothing keeps it open any more.
      await forgetOpen(report, workspaceId).catch(() => undefined);
      const sessions = await partiesOf(await readWork(root), records, workspaceId);
      if (sessions.length === 0) return;
      const move = () => moveWorkOf(root, (ledger) => retireParties(ledger, sessions), new Date());
      // Once more when another process held the store.
      await move().catch(move);
    },
  };
}
