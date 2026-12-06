import { randomBytes } from "node:crypto";
import { resolve } from "node:path";

import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  askOwner,
  askWork,
  assignWork,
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
} from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger } from "@lervo/repository-knowledge-runtime";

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
  questionOf,
  splitProgram,
  verdictOf,
  WORKSPACE_ID,
  workUsage,
  WorkUsageError,
  type WorkAction,
  type WorkValues,
} from "./work-command-arguments.js";
import { answerJson, changeAnswer, movedUpTo, ownWorkText } from "./work-command-text.js";
import { commitNamed } from "./work-commits.js";
import { heldTarget } from "./work-held-target.js";
import { readDoneLanded, refusalFailure, type RefusalMisses } from "./work-done-landed.js";
import { authorOf, broughtChanges, isNewResult } from "./work-newness.js";
import { learnedLine } from "./work-learned-command.js";
import { ownWork } from "./work-own-records.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { handOverWait, isWaitRefused, type StartRunner } from "./work-wait.js";
import { waitAnswer } from "./work-wait-text.js";
import { runWaitRunnerProcess } from "./work-wait-runner.js";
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
  /** The merges Git would not count as carrying an approved commit, kept for a refusal's text. */
  readonly misses: RefusalMisses;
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

const done: Action = async (context, ledger) => {
  const itemId = itemOf(context, ledger);
  const verdict = verdictOf(context.values);
  const commit = await resultCommit(context);
  const reviewed = ledger.records.get(ledger.records.get(itemId)?.reviews ?? "");
  // An approval holds for one commit, so the reviewer says which it read.
  if (verdict === "approve" && commit === null && reviewed?.result?.commit != null)
    throw new WorkUsageError("Name the commit you approve with --commit.");
  // A merge that lands an approved commit is approved with it, here and in the results under it.
  const reading = await readDoneLanded(context.repositoryRoot, ledger, itemId, commit);
  return (latest) => {
    if (!reading.current(latest)) throw new WorkChangedMeanwhile();
    for (const [code, misses] of reading.missesFor(latest, context.caller.agent))
      context.misses.set(code, misses);
    return finishWork(latest, {
      itemId,
      by: context.caller.agent,
      turnItemId: turnItemOf(context, latest),
      result: { commit, branch: context.values.branch ?? null, verdict, messageDigest: null },
      now: context.now.toISOString(),
      landed: reading.landed,
    });
  };
};

const ask: Action = async (context, ledger) => {
  const { to } = context.values;
  const named = questionOf(context.values);
  const itemId = itemOf(context, ledger);
  const { agent } = context.caller;
  const changedFiles = await broughtChanges(context, ledger.records.get(itemId));
  // pli_98646d07: the worker's question for the owner is a record that work can wait for.
  if (to === "owner") {
    const question = {
      itemId,
      questionId: `pli_${randomBytes(12).toString("hex")}`,
      by: agent,
      ...named,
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

/** The actions that change a record with one move; `wait` may start a runner first. */
type MoveAction = Exclude<WorkAction, "wait">;

const ACTIONS: Readonly<Record<MoveAction, Action>> = {
  assign,
  done,
  ask,
  return: giveBack,
  drop,
};

async function change(context: Context, action: MoveAction): Promise<WorkMove> {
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

/** `lervo work` (ADR-0700): what the calling agent does to work records. Text says the rest. */
export async function runWorkCommand(
  args: string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv = process.env,
  startRunner?: StartRunner,
): Promise<number> {
  // The runner a wait starts (ADR-0730) is this CLI too, and no command an agent types.
  if (args[0] === "wait-runner" && args.length === 2) return runWaitRunnerProcess(args[1]!);
  const { head, program } = splitProgram(args);
  const json = head.includes("--json");
  try {
    const { values, positionals } = parseWorkArguments(head);
    const [action, item] = positionals;
    checkWorkArguments(action, positionals, values);
    // With --json, stderr stays empty: what a text caller is told on stderr, such as that a
    // worktree keeps its own store, goes into the answer's `warnings` instead.
    const warnings: string[] = [];
    const warn = json ? (line: string) => void warnings.push(line.trim()) : io.stderr;
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."), undefined, warn);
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
        misses: new Map(),
      };
      if (action === "list") {
        const own = ownWork(readWorkLedger(storage), caller.agent);
        io.stdout(json ? answerJson(own, warnings) : ownWorkText(own, caller.agent));
        return 0;
      }
      if (program.length > 0 && action !== "wait")
        throw new WorkUsageError(`${action} takes no program after --.`);
      if (action === "wait") {
        const handed = await handOverWait({
          storage,
          root: roots.evidenceRoot,
          agent: caller.agent,
          itemId: itemOf(context, readWorkLedger(storage)),
          values,
          program,
          cwd: io.cwd,
          now: context.now,
          executedBy: context.executedBy,
          ...(startRunner === undefined ? {} : { startRunner }),
        }).catch((error: unknown) => {
          throw isWaitRefused(error) ? refusalFailure(error.move, context.misses) : error;
        });
        io.stdout(waitAnswer(handed, program, json, warnings));
        return 0;
      }
      const move = await change(context, action as MoveAction);
      if (!move.ok) throw refusalFailure(move, context.misses);
      const ledger = readWorkLedger(storage);
      const record = ledger.records.get(move.itemId)!;
      // A requester's `done` accepts the worker's result; the worker's own `done` wrote its memory.
      const accepted =
        action === "done" &&
        record.worker.kind === "agent" &&
        record.worker.agentId !== caller.agent.agentId;
      // ADR-0726 decision 1: what the agent learned, in its own words, kept with the change. The
      // record and its verdicts already say what was done, so no entry is written for that.
      const learned =
        values.learned === undefined || move.events.length === 0
          ? ""
          : await learnedLine(context, roots, record, values).catch(
              (error: unknown) =>
                `What you learned was not kept: ${error instanceof Error ? error.message : String(error)}`,
            );
      if (learned !== "" && json) warnings.push(learned);
      // A note that fails is made up by the next change; the change itself is written.
      await noteFinishedConversations(storage.manifest.projectId, ledger, environment).catch(
        () => undefined,
      );
      io.stdout(
        changeAnswer({
          json,
          action: action as WorkAction,
          changed: move.events.length > 0,
          record,
          accepted,
          question: ledger.questions.has(record.itemId),
          memoryMiss: null,
          movedUpTo: movedUpTo(move.events, move.itemId),
          heldTarget: heldTarget(ledger, record, caller.agent.agentId, context.now.toISOString()),
          warnings,
        }),
      );
      if (learned !== "" && !json) io.stdout(`${learned}\n`);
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
