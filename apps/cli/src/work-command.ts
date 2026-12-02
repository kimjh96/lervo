import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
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
  type WorkRecord,
  type WorkVerdict,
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
import { ownWorkText, refusalText } from "./work-command-text.js";
import { bringsNewWork, commitNamed, committedSince } from "./work-commits.js";
import { ownWork } from "./work-own-records.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { teamAgents } from "./workspace-participants.js";

export const workUsage = [
  "  lervo work list [--root <path>] [--json]",
  "  lervo work assign --to <agent-id> --title <text> --done-when <text> [--after <item-id>]... [--reviews <item-id>] [--in <workspace-id>] [--root <path>] [--json]",
  "  lervo work assign <item-id> --to <agent-id> [--in <workspace-id>] [--root <path>] [--json]   (hands the work over)",
  "  lervo work done [<item-id>] [--commit <sha> [--branch <name>]] [--approve | --problem] [--root <path>] [--json]",
  "  lervo work ask [<item-id>] [--to <agent-id|owner>] [--root <path>] [--json]",
  "  lervo work return <item-id> [--root <path>] [--json]",
  "  lervo work drop <item-id> [--aside] [--root <path>] [--json]",
  "    The caller is the session's agent, never a flag. Without <item-id>, done and ask mean the work this turn is for.",
].join("\n");

const ITEM_ID = /^pli_[a-f0-9]{24}$/u;
const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
const WORKSPACE_ID = /^wsp_[a-f0-9]{24}$/u;
/** The longest `--title` and `--done-when` an event holds. */
const MAXIMUM_LINE = 240;
/** How often a change starts over because the record changed while Git was asked. */
const ATTEMPTS = 5;

class WorkUsageError extends Error {}
/** The record is no longer as it was when Git was asked about it. */
class WorkChangedMeanwhile extends Error {}

function parse(args: string[]) {
  return parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      to: { type: "string" },
      in: { type: "string" },
      title: { type: "string" },
      "done-when": { type: "string" },
      after: { type: "string", multiple: true },
      reviews: { type: "string" },
      commit: { type: "string" },
      branch: { type: "string" },
      approve: { type: "boolean" },
      problem: { type: "boolean" },
      aside: { type: "boolean" },
      root: { type: "string" },
      json: { type: "boolean" },
    },
  });
}
type Values = ReturnType<typeof parse>["values"];
type Option = Exclude<keyof Values, "root" | "json">;

interface Context {
  readonly storage: ProjectStorage;
  readonly repositoryRoot: string;
  readonly caller: WorkCaller;
  readonly values: Values;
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

function lineOf(value: string | undefined, option: string): string {
  const text = value?.trim() ?? "";
  if (text === "" || text.length > MAXIMUM_LINE || /[\r\n]/u.test(text))
    throw new WorkUsageError(`${option} is one line of 1 to ${MAXIMUM_LINE} characters.`);
  return text;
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
    const extra = (["title", "done-when", "after", "reviews"] as const).find(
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
  const named = [
    ...(values.after ?? []),
    ...(values.reviews === undefined ? [] : [values.reviews]),
  ];
  if (!named.every((value) => ITEM_ID.test(value)))
    throw new WorkUsageError("--after and --reviews take the ID of work.");
  const itemId = `pli_${randomBytes(12).toString("hex")}`;
  return (latest) =>
    assignWork(latest, {
      itemId,
      by: caller.agent,
      to,
      turnItemId: turnItemOf(context, latest),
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

function verdictOf(values: Values): WorkVerdict | null {
  if (values.approve === true && values.problem === true)
    throw new WorkUsageError("Give one of --approve and --problem.");
  return values.approve === true ? "approve" : values.problem === true ? "problem" : null;
}

const done: Action = async (context, ledger) => {
  const itemId = itemOf(context, ledger);
  const verdict = verdictOf(context.values);
  const commit = await resultCommit(context);
  const reviewed = ledger.records.get(ledger.records.get(itemId)?.reviews ?? "");
  // An approval holds for one commit, so the reviewer says which it read.
  if (verdict === "approve" && commit === null && reviewed?.result?.commit != null)
    throw new WorkUsageError("Name the commit you approve with --commit.");
  return (latest) =>
    finishWork(latest, {
      itemId,
      by: context.caller.agent,
      turnItemId: turnItemOf(context, latest),
      result: { commit, branch: context.values.branch ?? null, verdict, messageDigest: null },
      now: context.now.toISOString(),
    });
};

const ask: Action = async (context, ledger) => {
  const { to } = context.values;
  if (to !== undefined && to !== "owner" && !AGENT_ID.test(to))
    throw new WorkUsageError("--to is `owner` or the ID of an agent above you.");
  const itemId = itemOf(context, ledger);
  const { agent } = context.caller;
  const changedFiles = await broughtChanges(context, ledger.records.get(itemId));
  const asked = (latest: WorkLedger): WorkParty => {
    if (to === "owner") return OWNER;
    if (to !== undefined) return { ...agent, agentId: to };
    const record = latest.records.get(itemId);
    if (record === undefined) return OWNER;
    const above = partiesAbove(latest, record);
    return above[above.findIndex((party) => sameParty(party, agent)) + 1] ?? OWNER;
  };
  return (latest) => askWork(latest, { itemId, by: agent, to: asked(latest), changedFiles });
};

/** Whether a result's commit holds something its worker made since it took the work. */
async function isNewResult(context: Context, record: WorkRecord, commit: string): Promise<boolean> {
  const worktree = await context.caller.worktreeOf(record.worker);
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
  const record = ledger.records.get(itemId);
  const given = record?.result?.commit ?? null;
  // The rules count any other commit as something new, so only one that is new reaches them.
  const isNew =
    record !== undefined && given !== null && (await isNewResult(context, record, given));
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

const ACTIONS = { assign, done, ask, return: giveBack, drop } as const;
type ActionName = keyof typeof ACTIONS;

const OPTIONS: Readonly<Record<ActionName | "list", readonly Option[]>> = {
  list: [],
  assign: ["to", "in", "title", "done-when", "after", "reviews"],
  done: ["commit", "branch", "approve", "problem"],
  ask: ["to"],
  return: [],
  drop: ["aside"],
};

function checkArguments(action: string | undefined, positionals: string[], values: Values): void {
  if (action === undefined || !Object.hasOwn(OPTIONS, action))
    throw new WorkUsageError("Specify a work action: list, assign, done, ask, return, or drop.");
  if (positionals.length > (action === "list" ? 1 : 2))
    throw new WorkUsageError(`${action} takes ${action === "list" ? "no" : "one"} <item-id>.`);
  if (positionals[1] !== undefined && !ITEM_ID.test(positionals[1]))
    throw new WorkUsageError(`"${positionals[1]}" is not the ID of work.`);
  const allowed: readonly string[] = [...OPTIONS[action as ActionName], "root", "json"];
  const other = Object.keys(values).find((name) => !allowed.includes(name));
  if (other !== undefined) throw new WorkUsageError(`${action} takes no --${other}.`);
}

async function change(context: Context, action: ActionName): Promise<WorkMove> {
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

const SAID: Readonly<Record<ActionName, string>> = {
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
    const { values, positionals } = parse(args);
    const [action, item] = positionals;
    checkArguments(action, positionals, values);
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
      const move = await change(context, action as ActionName);
      if (!move.ok)
        throw new CommandFailure(move.code, refusalText(move.code, move.involves), {
          itemId: move.itemId,
          involves: move.involves,
        });
      const ledger = readWorkLedger(storage);
      const record = ledger.records.get(move.itemId)!;
      // A note that fails is made up by the next change; the change itself is written.
      await noteFinishedConversations(storage.manifest.projectId, ledger, environment).catch(
        () => undefined,
      );
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, action, changed: move.events.length > 0, record }, null, 2)}\n`
          : move.events.length === 0
            ? `${record.itemId} "${record.title}" is already open; no second one was made.\n`
            : `${SAID[action as ActionName]} ${record.itemId} "${record.title}".\n`,
      );
      return 0;
    } finally {
      await storage.close();
    }
  } catch (error) {
    if (error instanceof WorkUsageError || error instanceof TypeError) {
      io.stderr(`${error.message}\n${workUsage}\n`);
      return 1;
    }
    writeCommandError(io, error, { json });
    return 1;
  }
}
