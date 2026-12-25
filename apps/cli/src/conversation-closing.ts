// Closing a finished sub-conversation (ADR-0700, ADR-0703): what is checked before anything is
// removed and once more right before each worktree goes, what is recorded of it, and where the
// records of a removed conversation go. What cannot be checked is kept.
import { listAgents } from "@lervo/agent-workforce";
import type { ConversationKeptReasonV1 } from "@lervo/application-contract";
import { partyKey, type WorkAgent, type WorkLedger } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import {
  closedWorktreeFilesDirectory,
  conversationCleanupReportPath,
  forgetOpen,
  recordKept,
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
import { workstreamTitle } from "./workstream-title.js";
import { closeWorktree, type WorktreeClosed, type WorktreeToClose } from "./worktree-closing.js";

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
   * Closes a worktree by `remove`, with what brings it back recorded before it goes. Refuses with
   * `conversation_not_recorded`, `worktree_closing`, or `worktree_files_not_carried`.
   */
  closing(
    launch: HostedPlace,
    closing: WorktreeToClose,
    remove: () => Promise<void>,
  ): Promise<WorktreeClosed>;
  /**
   * Hands the removed conversation's records on, and forgets that it was kept. Those of a `finished`
   * one, which its owner did not remove, go on in the conversation above (ADR-0879).
   */
  leave(root: string, launch: HostedPlace, finished: boolean): Promise<void>;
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
    closing: (launch, closing, remove) => closeWorktree({ report, files }, launch, closing, remove),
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
