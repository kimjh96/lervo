// Closing a finished sub-conversation (ADR-0700, ADR-0703): what is checked before anything is
// removed and once more right before each worktree goes, what is recorded of it, and where the
// records of a removed conversation go. What cannot be checked is kept.
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { listAgents } from "@lervo/agent-workforce";
import type { ConversationKeptReasonV1 } from "@lervo/application-contract";
import { partyKey, sha256, type WorkAgent, type WorkLedger } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import {
  carriedDirectories,
  closedWorktreeFilesDirectory,
  conversationCleanupReportPath,
  forgetOpen,
  recordClosing,
  recordKept,
  recordNotClosed,
  type RemovedWorktree,
} from "./conversation-cleanup-report.js";
import {
  conversationOpenWork,
  conversationParties,
  conversationWorkFinished,
  conversationWorkWentOn,
  moveWorkOf,
  readWork,
  retireParties,
} from "./conversation-work.js";
import { carryFiles, FilesNotCarried } from "./conversation-worktree-carry.js";
import {
  type UncommittedChanges,
  worktreeState,
  type WorktreeState,
} from "./conversation-worktree-state.js";
import {
  hostedConversationProfilesPath,
  ownerConversationTitle,
} from "./hosted-conversation-profiles.js";
import {
  hostedLaunchRecordsPath,
  type HostedPlace,
  readHostedLaunchRecords,
} from "./hosted-launch-records.js";
import { openConversationAbove, roomSessionRecords } from "./hosted-launch-conversations.js";
import { type ReadSessionTranscript, sessionTranscript } from "./room-session-transcript.js";
import { keepClosedWords } from "./work-closed-words.js";
import { workWordsDirectory } from "./work-words-store.js";
import { runGit } from "./workspace-base-git.js";
import { workstreamTitle } from "./workstream-title.js";

export interface KeptWorktree {
  readonly path: string;
  readonly title: string;
  /** Whether only this worktree was left: its conversation closed, or its agent left it. */
  readonly closed: boolean;
  /** Its agent left it, and no conversation closed. */
  readonly agentLeft?: true;
  readonly reason: ConversationKeptReasonV1;
}

/** What removing a hosted workspace does for the work of its conversation. */
export interface ConversationClosingEffects {
  /** Refuses with `conversation_not_finished` unless it is a sub-conversation whose work ended. */
  assertFinished(root: string, launch: HostedPlace): Promise<void>;
  /** What becomes of the worktree as it is now; `uncommitted` is `open` unless said otherwise. */
  state(worktree: string, uncommitted?: UncommittedChanges): Promise<WorktreeState>;
  title(launch: HostedPlace, worktree: string | null): Promise<string>;
  /**
   * Keeps what was said on each open record of the conversation, before anything is removed: no
   * transcript of its sessions can be read once their worktrees are gone. Refuses with
   * `conversation_not_recorded` when the words cannot be written.
   */
  keepWords(root: string, launch: HostedPlace, title: string): Promise<void>;
  /** Lists why the conversation stays open, or that a worktree was left when it closed. */
  kept(launch: HostedPlace, kept: KeptWorktree): Promise<void>;
  /** Nothing keeps the conversation open any more: it closed, or it has work again. */
  notOpen(launch: HostedPlace): Promise<void>;
  /**
   * Records what brings the worktree back, before it is removed, and keeps its commit in Git for as
   * long, with `commits` only its reflog reaches; then carries the files at `carry` out of it.
   * Refuses when that cannot be done: `conversation_not_recorded`, or `worktree_files_not_carried`
   * with everything put back.
   */
  closing(
    launch: HostedPlace,
    closing: {
      root: string;
      title: string;
      worktree: string;
      carry: readonly string[];
      commits: readonly string[];
      /** It is inside the conversation's place, which stays, as the conversation does. */
      insidePlace?: true;
    },
  ): Promise<{
    /**
     * Puts everything back, because the worktree stays. Refuses with `worktree_files_not_carried`,
     * naming where they are, when files did not all go back.
     */
    undo(): Promise<void>;
  }>;
  /**
   * Hands the removed conversation's records on, and forgets that it was kept. Those of a `finished`
   * one, which its owner did not remove, go on in the conversation above (ADR-0879).
   */
  leave(root: string, launch: HostedPlace, finished: boolean): Promise<void>;
}

/** The branch the worktree has checked out, or null on a detached `HEAD`. */
const branchOf = (worktree: string) =>
  runGit(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => null);

/** The name a worktree's refs and the directories of its files go by. */
const nameOf = (worktree: string) =>
  sha256(worktree).slice("sha256:".length, "sha256:".length + 16);

/** A directory for the files of this close alone, so no other close writes over or deletes them. */
async function directoryForFiles(files: string, workspaceId: string, worktree: string) {
  const directory = resolve(files, workspaceId);
  await mkdir(directory, { recursive: true });
  return mkdtemp(resolve(directory, `${nameOf(worktree)}-`));
}

/**
 * What brings the worktree back: its commit held by a ref of its own, each commit only its reflog
 * reaches held by a ref beside it.
 */
async function keepInGit(
  root: string,
  {
    workspaceId,
    worktree,
    commits,
  }: { workspaceId: string; worktree: string; commits: readonly string[] },
): Promise<RemovedWorktree> {
  const head = await runGit(worktree, ["rev-parse", "HEAD"]);
  const headRef = `refs/lervo/closed/${workspaceId}/${nameOf(worktree)}`;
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
  };
}

/** Lets go of the refs that kept a removed worktree's commits. */
async function forgetRefs({ repositoryRoot, headRef, commitRefs = [] }: RemovedWorktree) {
  for (const ref of [headRef, ...commitRefs])
    await runGit(repositoryRoot, ["update-ref", "-d", ref]).catch(() => undefined);
}

/**
 * Deletes the files carried out of a removed worktree, only from where a close puts them,
 * `<files>/<workspace>/<worktree>-<close>`, whatever the report says.
 */
async function forgetFiles(files: string, worktree: RemovedWorktree): Promise<void> {
  for (const directory of carriedDirectories(worktree)) {
    const parts = relative(files, directory).split(sep);
    if (!isAbsolute(directory) || parts.length !== 2) continue;
    if (parts.some((part) => part === "" || part === "." || part === "..")) continue;
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    // The conversation's directory goes with its last one, and only when nothing is in it.
    await rmdir(dirname(directory)).catch(() => undefined);
  }
}

/** Lets go of what brought removed worktrees back: their refs, and the files carried out of them. */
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
  transcript: ReadSessionTranscript = sessionTranscript,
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
      const above = openConversationAbove(await readHostedLaunchRecords(records), launch);
      if (conversationWorkFinished(ledger, workspaceId, above)) return;
      const sessions = await roomSessionRecords(records, workspaceId);
      const agentIds = sessions.flatMap(({ agentId }) => (agentId === undefined ? [] : [agentId]));
      if (!conversationWorkWentOn(ledger, workspaceId, agentIds))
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
    async keepWords(root, { workspaceId }, title) {
      const ledger = await readWork(root);
      await keepClosedWords(ledger, conversationOpenWork(ledger, workspaceId), {
        title,
        launches: await readHostedLaunchRecords(records),
        team: await listAgents(root).catch(() => []),
        transcript,
        directory: workWordsDirectory(environment),
      }).catch(() => {
        throw new CommandFailure(
          "conversation_not_recorded",
          "Lervo cannot keep what was said on the conversation's open work, so it closes nothing.",
          { workspaceId },
        );
      });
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
    async closing(launch, { root, title, worktree, carry, commits, insidePlace }) {
      const { workspaceId, projectId } = launch;
      const lervoFiles =
        carry.length === 0 ? undefined : await directoryForFiles(files, workspaceId, worktree);
      // Only while it is empty.
      const dropDirectory = async () => {
        if (lervoFiles === undefined) return;
        await rmdir(lervoFiles).catch(() => undefined);
        await rmdir(dirname(lervoFiles)).catch(() => undefined);
      };
      const inGit = await keepInGit(root, { workspaceId, worktree, commits }).catch(
        async (error: unknown) => {
          await dropDirectory();
          throw error;
        },
      );
      const removed = { ...inGit, ...(lervoFiles === undefined ? {} : { lervoFiles }) };
      const { written, dropped } = await recordClosing(
        report,
        { workspaceId, projectId, title, ...(insidePlace === true ? { insidePlace } : {}) },
        removed,
        new Date(),
      );
      if (written === "unreadable") {
        await forgetRefs(removed);
        await dropDirectory();
        throw new CommandFailure(
          "conversation_not_recorded",
          "Lervo cannot record what it closes, so it closes nothing.",
          { workspaceId },
        );
      }
      await forgetClosed(files, dropped);
      // The worktree stays, so nothing says it went. A file that did not go back stays where it
      // went, on the record, and so does what an earlier close left.
      const notClosed = async (broughtBack: boolean) => {
        const returned = broughtBack ? lervoFiles : undefined;
        await recordNotClosed(report, { workspaceId, worktree }, returned, new Date());
        await forgetRefs(removed);
        await dropDirectory();
      };
      const notCarried = (message: string, broughtBack: boolean) =>
        new CommandFailure("worktree_files_not_carried", message, {
          workspaceId,
          path: worktree,
          ...(broughtBack ? {} : { kept: lervoFiles }),
        });
      const carried =
        lervoFiles === undefined
          ? null
          : await carryFiles(worktree, carry, lervoFiles).catch(async (error: unknown) => {
              const broughtBack = error instanceof FilesNotCarried && error.broughtBack;
              await notClosed(broughtBack);
              throw notCarried(
                "Lervo could not move the files Git ignores out of the worktree, so it left the worktree.",
                broughtBack,
              );
            });
      return {
        async undo() {
          const broughtBack = (await carried?.bringBack()) ?? true;
          await notClosed(broughtBack);
          if (!broughtBack)
            throw notCarried(
              "Lervo could not put every file Git ignores back into the worktree, which stays.",
              false,
            );
        },
      };
    },
    async leave(root, launch, finished) {
      const { workspaceId } = launch;
      // Whoever removed it, nothing keeps it open any more.
      await forgetOpen(report, workspaceId).catch(() => undefined);
      const sessions = await partiesOf(await readWork(root), records, workspaceId);
      if (sessions.length === 0) return;
      const above = finished
        ? openConversationAbove(await readHostedLaunchRecords(records), launch)
        : null;
      const move = () =>
        moveWorkOf(root, (ledger) => retireParties(ledger, sessions, above), new Date());
      // Once more when another process held the store.
      await move().catch(move);
    },
  };
}
