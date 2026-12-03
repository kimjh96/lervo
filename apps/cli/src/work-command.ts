import { randomBytes } from "node:crypto";
import { resolve } from "node:path";

import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  askOwner,
  askWork,
  assignWork,
  childrenOf,
  dropWork,
  finishWork,
  handWork,
  OWNER,
  partiesAbove,
  returnWork,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  type WorkParty,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import {
  earlierResultCommits,
  moveWork,
  readWorkHistory,
  readWorkLedger,
} from "@lervo/repository-knowledge-runtime";

import { noteFinishedConversations } from "./conversation-finished.js";
import { CommandFailure, writeCommandError } from "./command-error-output.js";
import type { CliIo } from "./types.js";
import { callerOfWork, type WorkCaller } from "./work-caller.js";
import {
  AGENT_ID,
  checkWorkArguments,
  ITEM_ID,
  lineOf,
  parseWorkArguments,
  verdictOf,
  WORKSPACE_ID,
  workUsage,
  WorkUsageError,
  type WorkAction,
  type WorkValues,
} from "./work-command-arguments.js";
import { ownWorkText, refusalText } from "./work-command-text.js";
import { bringsNewWork, commitNamed, committedSince, landedBy } from "./work-commits.js";
import { rememberWork, workDoneMemory } from "./work-memory.js";
import { ownWork } from "./work-own-records.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { teamAgents } from "./workspace-participants.js";

/** How often a change starts over because the record changed while Git was asked. */
const ATTEMPTS = 5;

/** The record is no longer as it was when Git was asked about it. */
class WorkChangedMeanwhile extends Error {}

interface Context {
  readonly storage: ProjectStorage;
  readonly repositoryRoot: string;
  readonly caller: WorkCaller;
  readonly values: WorkValues;
  readonly item: string | undefined;
  readonly now: Date;
  readonly executedBy: string | null;
}

/** Decides from one copy of the records; what Git says of them is asked before. */
type Decide = (ledger: WorkLedger) => WorkMove;
type Action = (context: Context, ledger: WorkLedger) => Promise<Decide>;

const turnItemOf = (context: Context, ledger: WorkLedger): string | null =>
  ledger.sessions.get(context.caller.sessionDigest)?.itemId ?? null;

function itemOf(context: Context, ledger: WorkLedger): string {
  const item = context.item ?? turnItemOf(context, ledger);
  if (item === null)
    throw new WorkUsageError("This turn is for no work; name the work with <item-id>.");
  return item;
}

/** The agent and the conversation `--to` and `--in` name; the conversation is the caller's own. */
async function receiverOf(context: Context): Promise<WorkAgent> {
  const { to, in: workspaceId = context.caller.agent.workspaceId } = context.values;
  if (to === undefined || !AGENT_ID.test(to))
    throw new WorkUsageError("--to is an agent's ID, as your team's list names it.");
  if (!WORKSPACE_ID.test(workspaceId)) throw new WorkUsageError("--in is a conversation's ID.");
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

/** When the caller last asked on this record or handed it over, or took it. */
function lastTried(context: Context, record: WorkRecord): number {
  const tried = readWorkHistory(context.storage, record.itemId).findLast(
    ({ cause, by }) =>
      (cause === "asked" || cause === "handed" || cause === "up") &&
      sameParty(by, context.caller.agent),
  );
  return Date.parse(tried?.occurredAt ?? record.createdAt);
}

/** Whether the caller, as the record's worker, committed something since it last tried. */
async function broughtChanges(context: Context, record: WorkRecord | undefined): Promise<boolean> {
  if (record === undefined || !sameParty(record.worker, context.caller.agent)) return false;
  const worktree = await context.caller.worktreeOf(record.worker);
  return worktree !== null && committedSince(worktree, lastTried(context, record));
}

const assign: Action = async (context, ledger) => {
  const { values, caller } = context;
  const to = await receiverOf(context);
  if (context.item !== undefined) {
    const extra = (["title", "done-when", "parent", "after", "reviews"] as const).find(
      (name) => values[name] !== undefined,
    );
    if (extra !== undefined)
      throw new WorkUsageError(`Handing work over changes only its worker; drop --${extra}.`);
    const itemId = context.item;
    const changedFiles = await broughtChanges(context, ledger.records.get(itemId));
    return (latest) => handWork(latest, { itemId, by: caller.agent, to, changedFiles });
  }
  const title = lineOf(values.title, "--title");
  const doneWhen = lineOf(values["done-when"], "--done-when");
  const named = [values.parent, ...(values.after ?? []), values.reviews].filter(
    (value) => value !== undefined,
  );
  if (!named.every((value) => ITEM_ID.test(value)))
    throw new WorkUsageError("--parent, --after, and --reviews take the ID of work.");
  const itemId = `pli_${randomBytes(12).toString("hex")}`;
  return (latest) =>
    assignWork(latest, {
      itemId,
      by: caller.agent,
      to,
      parentId: values.parent ?? null,
      title,
      doneWhen,
      after: [...new Set(values.after ?? [])],
      reviews: values.reviews ?? null,
      now: context.now.toISOString(),
    });
};

async function resultCommit(context: Context): Promise<string | null> {
  const { commit, branch } = context.values;
  if (commit === undefined) {
    if (branch !== undefined) throw new WorkUsageError("--branch says where --commit is.");
    return null;
  }
  const found = await commitNamed(context.repositoryRoot, commit);
  if (found === null)
    throw new CommandFailure(
      "work_commit_unknown",
      `${commit} is not a commit of this repository.`,
    );
  if (branch !== undefined && !(await context.caller.branchHolds(branch, found)))
    throw new CommandFailure("work_branch_without_commit", `${branch} does not hold ${found}.`);
  return found;
}

const done: Action = async (context, ledger) => {
  const itemId = itemOf(context, ledger);
  const verdict = verdictOf(context.values);
  const commit = await resultCommit(context);
  const reviewed = ledger.records.get(ledger.records.get(itemId)?.reviews ?? "");
  // An approval holds for one commit, so the reviewer says which it read.
  if (verdict === "approve" && commit === null && reviewed?.result?.commit != null)
    throw new WorkUsageError("Name the commit you approve with --commit.");
  // A merge that lands an approved commit is approved with it, here and in the results under it.
  const under = childrenOf(ledger, itemId).map((item) => item.result?.commit ?? null);
  const landed = await landedBy(context.repositoryRoot, [commit, ...under]);
  return (latest) =>
    finishWork(latest, {
      itemId,
      by: context.caller.agent,
      turnItemId: turnItemOf(context, latest),
      result: { commit, branch: context.values.branch ?? null, verdict, messageDigest: null },
      now: context.now.toISOString(),
      landed,
    });
};

const ask: Action = async (context, ledger) => {
  const { to, title, "done-when": doneWhen } = context.values;
  if (to !== undefined && to !== "owner" && !AGENT_ID.test(to))
    throw new WorkUsageError("--to is `owner` or the ID of an agent above you.");
  if (to !== "owner" && (title !== undefined || doneWhen !== undefined))
    throw new WorkUsageError(
      "--title and --done-when name a question for the owner: add --to owner.",
    );
  const itemId = itemOf(context, ledger);
  const { agent } = context.caller;
  const changedFiles = await broughtChanges(context, ledger.records.get(itemId));
  // pli_98646d07: the worker's question for the owner is a record that work can wait for.
  if (to === "owner") {
    const question = {
      itemId,
      questionId: `pli_${randomBytes(12).toString("hex")}`,
      by: agent,
      title: title === undefined ? null : lineOf(title, "--title"),
      doneWhen: doneWhen === undefined ? null : lineOf(doneWhen, "--done-when"),
      now: context.now.toISOString(),
      changedFiles,
    };
    return (latest) => askOwner(latest, question);
  }
  const asked = (latest: WorkLedger): WorkParty => {
    if (to !== undefined) return { ...agent, agentId: to };
    const record = latest.records.get(itemId);
    if (record === undefined) return OWNER;
    const above = partiesAbove(latest, record);
    return above[above.findIndex((party) => sameParty(party, agent)) + 1] ?? OWNER;
  };
  return (latest) => askWork(latest, { itemId, by: agent, to: asked(latest), changedFiles });
};

/**
 * Who makes what a result is sent back for: the record's worker, or for a review, the worker of the
 * work it reviews, whose fix it is (pli_32684804).
 */
function authorOf(ledger: WorkLedger, record: WorkRecord): WorkAgent {
  const reviewed = record.reviews === null ? undefined : ledger.records.get(record.reviews);
  return reviewed?.worker ?? record.worker;
}

/** Whether a result's commit holds something its author made since the work was taken. */
async function isNewResult(
  context: Context,
  record: WorkRecord,
  commit: string,
  author: WorkAgent,
): Promise<boolean> {
  const worktree = await context.caller.worktreeOf(author);
  if (worktree === null) return false;
  const history = readWorkHistory(context.storage, record.itemId);
  const before = history.findLastIndex(({ record: was }) => !sameParty(was.worker, record.worker));
  const taken = history[before + 1]?.occurredAt ?? record.createdAt;
  return bringsNewWork({
    worktree,
    commit,
    earlier: earlierResultCommits(history),
    takenMs: Date.parse(taken),
  });
}

function namedItem(context: Context): string {
  if (context.item === undefined) throw new WorkUsageError("Name the work with <item-id>.");
  return context.item;
}

const giveBack: Action = async (context, ledger) => {
  const itemId = namedItem(context);
  const named = await resultCommit(context);
  const record = ledger.records.get(itemId);
  // A fix the result does not name is named by whoever sends it back.
  const given = named ?? record?.result?.commit ?? null;
  // The rules count any other commit as something new, so only one that is new reaches them.
  const isNew =
    record !== undefined &&
    given !== null &&
    (await isNewResult(context, record, given, authorOf(ledger, record)));
  return (latest) => {
    if (latest.records.get(itemId)?.revision !== record?.revision) throw new WorkChangedMeanwhile();
    return returnWork(latest, {
      itemId,
      by: context.caller.agent,
      turnItemId: turnItemOf(context, latest),
      commit: isNew ? given : null,
    });
  };
};

const drop: Action = async (context) => {
  const itemId = namedItem(context);
  return (latest) =>
    dropWork(latest, {
      itemId,
      by: context.caller.agent,
      aside: context.values.aside === true,
      turnItemId: turnItemOf(context, latest),
    });
};

const ACTIONS: Readonly<Record<WorkAction, Action>> = {
  assign,
  done,
  ask,
  return: giveBack,
  drop,
};

async function change(context: Context, action: WorkAction): Promise<WorkMove> {
  for (let attempt = 1; ; attempt += 1) {
    const decide = await ACTIONS[action](context, readWorkLedger(context.storage));
    try {
      return moveWork(context.storage, decide, {
        now: context.now.toISOString(),
        executedBy: context.executedBy,
      });
    } catch (error) {
      if (!(error instanceof WorkChangedMeanwhile)) throw error;
      if (attempt === ATTEMPTS)
        throw new CommandFailure(
          "work_changed",
          "The work changed while the command ran. Read it again with `lervo work list`.",
        );
    }
  }
}

const SAID: Readonly<Record<WorkAction, string>> = {
  assign: "Assigned",
  done: "Recorded the result of",
  ask: "Asked about",
  return: "Gave back",
  drop: "Dropped",
};

/** `lervo work` (ADR-0700): what the calling agent does to work records. Text says the rest. */
export async function runWorkCommand(
  args: string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseWorkArguments(args);
    const [action, item] = positionals;
    checkWorkArguments(action, positionals, values);
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const caller = await callerOfWork(environment, roots);
    const storage = await openProjectStorage(roots.evidenceRoot);
    try {
      const context: Context = {
        storage,
        repositoryRoot: roots.evidenceRoot,
        caller,
        values,
        item,
        now: new Date(),
        executedBy: await caller.executedBy(),
      };
      if (action === "list") {
        const own = ownWork(readWorkLedger(storage), caller.agent);
        io.stdout(
          json
            ? `${JSON.stringify({ schemaVersion: 1, ...own }, null, 2)}\n`
            : ownWorkText(own, caller.agent),
        );
        return 0;
      }
      const move = await change(context, action as WorkAction);
      if (!move.ok)
        throw new CommandFailure(move.code, refusalText(move.code, move.involves), {
          itemId: move.itemId,
          involves: move.involves,
        });
      const ledger = readWorkLedger(storage);
      const record = ledger.records.get(move.itemId)!;
      // A requester's `done` accepts the worker's result; the worker's own `done` wrote its memory.
      const accepted =
        action === "done" &&
        record.worker.kind === "agent" &&
        record.worker.agentId !== caller.agent.agentId;
      // ADR-0701: the memory a result or a verdict makes, written once, with the change.
      const memory =
        action === "done" && !accepted && move.events.length > 0
          ? workDoneMemory(ledger, move.itemId)
          : null;
      if (memory !== null)
        await rememberWork({
          storage,
          repositoryRoot: roots.executionRoot,
          change: memory,
          io,
          now: context.now,
        });
      // A note that fails is made up by the next change; the change itself is written.
      await noteFinishedConversations(storage.manifest.projectId, ledger, environment).catch(
        () => undefined,
      );
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, action, changed: move.events.length > 0, record }, null, 2)}\n`
          : move.events.length === 0
            ? `${record.itemId} "${record.title}" is already open; no second one was made.\n`
            : action === "ask" && ledger.questions.has(record.itemId)
              ? `Asked the owner ${record.itemId} "${record.title}". Assign work that waits for the answer with --after ${record.itemId}.\n`
              : `${accepted ? "Accepted the result of" : SAID[action as WorkAction]} ${record.itemId} "${record.title}".\n`,
      );
      return 0;
    } finally {
      await storage.close();
    }
  } catch (error) {
    // Every refusal leaves through here, so `--json` always gets one error envelope on stdout.
    if (!json && error instanceof WorkUsageError) io.stderr(`${error.message}\n${workUsage}\n`);
    else writeCommandError(io, error, { json });
    return 1;
  }
}
