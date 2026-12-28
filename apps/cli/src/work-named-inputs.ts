// What `lervo work` checks of the agents, conversations, and commits a command names (ADR-0700),
// before any record is read: who `--to` and `--in` name, and which commit `--commit` names.
import type { WorkAgent } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import {
  AGENT_ID,
  WORKSPACE_ID,
  WorkUsageError,
  type WorkValues,
} from "./work-command-arguments.js";
import type { WorkCaller } from "./work-caller.js";
import { commitNamed } from "./work-commits.js";
import { teamAgents } from "./workspace-participants.js";

/** What these checks read of a command. */
export interface NamedInputs {
  readonly repositoryRoot: string;
  readonly caller: WorkCaller;
  readonly values: WorkValues;
}

/** The form of `--to` and `--in`; whether they are there is `receiverOf`'s. */
export function checkReceiverNamed({ to, in: workspaceId }: WorkValues): void {
  if (to === undefined || !AGENT_ID.test(to))
    throw new WorkUsageError("--to is an agent's ID, as your team's list names it.");
  if (workspaceId !== undefined && !WORKSPACE_ID.test(workspaceId))
    throw new WorkUsageError("--in is a conversation's ID.");
}

/** A `--branch` says where a commit is, so it goes with one. */
export function checkCommitNamed({ commit, branch }: WorkValues): void {
  if (commit === undefined && branch !== undefined)
    throw new WorkUsageError("--branch says where --commit is.");
}

/** The agent and the conversation `--to` and `--in` name; the conversation is the caller's own. */
export async function receiverOf(context: NamedInputs): Promise<WorkAgent> {
  checkReceiverNamed(context.values);
  const { in: workspaceId = context.caller.agent.workspaceId } = context.values;
  const to = context.values.to!;
  if (!(await teamAgents(context.repositoryRoot)).some(({ agentId }) => agentId === to))
    throw new CommandFailure("work_worker_unknown", `${to} is not an active agent of your team.`);
  if (
    workspaceId !== context.caller.agent.workspaceId &&
    !(await context.caller.knowsConversation(workspaceId))
  )
    throw new CommandFailure(
      "work_conversation_unknown",
      `${workspaceId} is not a conversation of this project on this host.`,
    );
  return { kind: "agent", agentId: to, workspaceId };
}

/** The commit `--commit` names, checked against `--branch` when it is given; null without one. */
export async function resultCommit(context: NamedInputs): Promise<string | null> {
  const { commit, branch } = context.values;
  checkCommitNamed(context.values);
  if (commit === undefined) return null;
  const found = await commitNamed(context.repositoryRoot, commit);
  if (found === null)
    throw new CommandFailure(
      "work_commit_unknown",
      `${commit} is not a commit of this repository.`,
    );
  if (branch === undefined) return found;
  const holding = await context.caller.branchHolds(branch, found);
  if (holding.held) return found;
  // The remote copy is as old as the last fetch; a merge made since is missing until fetched.
  const fetch =
    holding.remoteCopy === null
      ? ""
      : ` ${holding.remoteCopy.remote}/${holding.remoteCopy.branch} is read as of the last fetch; if it was merged since, run \`git fetch ${holding.remoteCopy.remote} ${holding.remoteCopy.branch}\` and try again.`;
  throw new CommandFailure(
    "work_branch_without_commit",
    `${branch} does not hold ${found}.${fetch}`,
  );
}
