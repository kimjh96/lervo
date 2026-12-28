// The moves `lervo work` makes (ADR-0700): what Git says is read first, then one copy of the records
// decides, and the change starts over when the records changed meanwhile.
import { randomBytes } from "node:crypto";

import type { ProjectStorage } from "@lervo/project-storage";
import {
  askOwner,
  askWork,
  assignWork,
  dropWork,
  finishWork,
  handWork,
  openQuestionOf,
  returnWork,
  sameParty,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { moveWork, readActiveWorkLedger } from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import type { WorkCaller } from "./work-caller.js";
import {
  askedWordsOf,
  ITEM_ID,
  lineOf,
  questionOf,
  verdictOf,
  WorkUsageError,
  type WorkAction,
  type WorkValues,
} from "./work-command-arguments.js";
import { readDoneLanded, type RefusalMisses } from "./work-done-landed.js";
import { readTakeOnMain } from "./work-main-holds.js";
import { receiverOf, resultCommit } from "./work-named-inputs.js";
import { isNamedOrigin, namedOrigin } from "./work-named-origin.js";
import { ORIGIN_FORM_TEXT } from "./work-named-origin-text.js";
import { broughtChanges, sentBackCommit } from "./work-newness.js";
import { decideWithSteps, nameNextSteps, type NextStepsCaller } from "./work-next-steps.js";
import { ownerDelegateFor } from "./work-owner-delegate.js";
import { withWorkMoveLock } from "./work-move-lock.js";
import { givesNewWords } from "./work-question-words.js";
import { refuseRuleDeniedMove } from "./work-rule-move-refusal.js";
import {
  addCheckedMove,
  clearRulePoints,
  reviewRuleResults,
  type RulePointsPending,
} from "./work-rule-point-results.js";

/** How often a change starts over because the record changed while Git was asked. */
const ATTEMPTS = 5;

/** The record is no longer as it was when Git was asked about it. */
class WorkChangedMeanwhile extends Error {}

export interface Context {
  readonly storage: ProjectStorage;
  readonly repositoryRoot: string;
  readonly caller: WorkCaller;
  readonly values: WorkValues;
  readonly item: string | undefined;
  /** The records named as next steps, `[]` for none, undefined when none were named. */
  readonly next: readonly string[] | undefined;
  readonly now: Date;
  /** Where this host keeps what is said beside the records. */
  readonly environment: NodeJS.ProcessEnv;
  readonly executedBy: string | null;
  /** The merges Git would not count as carrying an approved commit, kept for a refusal's text. */
  readonly misses: RefusalMisses;
  /** ADR-0743: the owner rule results the move records once it is written. */
  readonly rulePoints: RulePointsPending;
  /** What an action tells the caller beside its answer; a set, as an action may start over. */
  readonly notes: Set<string>;
}

/** Decides from one copy of the records; what Git says of them is asked before. */
type Decide = (ledger: WorkLedger) => WorkMove;
type Action = (context: Context, ledger: WorkLedger) => Promise<Decide>;

export const turnItemOf = (context: Context, ledger: WorkLedger): string | null =>
  ledger.sessions.get(context.caller.sessionDigest)?.itemId ?? null;

export function itemOf(context: Context, ledger: WorkLedger): string {
  const item = context.item ?? turnItemOf(context, ledger);
  if (item === null)
    throw new WorkUsageError("This turn is for no work; name the work with <item-id>.");
  return item;
}

/** ADR-0765: whether the caller acts for the owner on the record, as the project's agents say. */
const delegateOf = (context: Context, ledger: WorkLedger, itemId: string) =>
  ownerDelegateFor(context.repositoryRoot, ledger, itemId, context.caller.agent.agentId);

const assign: Action = async (context, ledger) => {
  const { values, caller } = context;
  const to = await receiverOf(context);
  if (context.item !== undefined) {
    const extra = (["title", "done-when", "from", "parent", "after", "reviews"] as const).find(
      (name) => values[name] !== undefined,
    );
    if (extra !== undefined)
      throw new WorkUsageError(`Handing work over changes only its worker; drop --${extra}.`);
    const itemId = context.item;
    const handed = ledger.records.get(itemId);
    // A record that is not there is refused by the move itself, which says why.
    if (handed !== undefined)
      addCheckedMove(
        context.rulePoints,
        await refuseRuleDeniedMove(context, to.agentId, "hand", handed.reviews !== null, {
          workspaceId: to.workspaceId,
        }),
      );
    const changedFiles = await broughtChanges(context, handed);
    const owner = await delegateOf(context, ledger, itemId);
    return (latest) => {
      if (!owner.current(latest)) throw new WorkChangedMeanwhile();
      const ownerDelegate = owner.delegate;
      return handWork(latest, { itemId, by: caller.agent, to, changedFiles, ownerDelegate });
    };
  }
  const title = lineOf(values.title, "--title");
  const doneWhen = lineOf(values["done-when"], "--done-when");
  const named = [values.parent, ...(values.after ?? []), values.reviews].filter(
    (value) => value !== undefined,
  );
  if (!named.every((value) => ITEM_ID.test(value)))
    throw new WorkUsageError("--parent, --after, and --reviews take the ID of work.");
  if (values.from !== undefined && !isNamedOrigin(values.from))
    throw new WorkUsageError(ORIGIN_FORM_TEXT);
  const turnItem = turnItemOf(context, ledger);
  const { origin, note } = await namedOrigin({
    root: context.repositoryRoot,
    ledger,
    from: values.from,
    agentId: caller.agent.agentId,
    near: [...named, ...(turnItem === null ? [] : [turnItem])],
    now: context.now,
  });
  if (note !== "") context.notes.add(note);
  addCheckedMove(
    context.rulePoints,
    await refuseRuleDeniedMove(context, to.agentId, "assign", values.reviews !== undefined, {
      workspaceId: to.workspaceId,
    }),
  );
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
      origin,
      now: context.now.toISOString(),
    });
};

const done: Action = async (context, ledger) => {
  const itemId = itemOf(context, ledger);
  const verdict = verdictOf(context.values);
  const commit = await resultCommit(context);
  const record = ledger.records.get(itemId);
  const reviewed = ledger.records.get(record?.reviews ?? "");
  // An approval holds for one commit, so the reviewer says which it read.
  if (verdict === "approve" && commit === null && reviewed?.result?.commit != null)
    throw new WorkUsageError("Name the commit you approve with --commit.");
  context.rulePoints.results.push(
    ...(await reviewRuleResults(context, context.values, { verdict, itemId, commit })),
  );
  // A merge that lands an approved commit is approved with it, here and in the results under it.
  const reading = await readDoneLanded(context.repositoryRoot, ledger, itemId, commit);
  // ADR-0771: a result that names no commit is taken on one main holds, and a reviewer approves on
  // its closed review only such a commit.
  const main = await readTakeOnMain(context.repositoryRoot, context.caller, record, commit);
  const owner = await delegateOf(context, ledger, itemId);
  return (latest) => {
    if (!reading.current(latest) || !owner.current(latest)) throw new WorkChangedMeanwhile();
    for (const [code, misses] of reading.missesFor(latest, context.caller.agent, owner.delegate))
      context.misses.set(code, misses);
    return finishWork(latest, {
      itemId,
      by: context.caller.agent,
      ownerDelegate: owner.delegate,
      turnItemId: turnItemOf(context, latest),
      result: {
        commit,
        branch: main.branch ?? context.values.branch ?? null,
        verdict,
        messageDigest: null,
      },
      now: context.now.toISOString(),
      landed: reading.landed,
      onMain: main.onMain,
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
    // The owner's list shows a question by its title, and the work's own title asks nothing.
    const worker = ledger.records.get(itemId)?.worker;
    if (named.title === null && worker !== undefined && sameParty(worker, agent))
      throw new WorkUsageError(
        "A question for the owner needs --title <text>: the owner's list shows it as the question.",
      );
    const open = named.title === null ? undefined : openQuestionOf(ledger, itemId, named.title);
    const asked = askedWordsOf(context.values);
    const question = {
      itemId,
      questionId: `pli_${randomBytes(12).toString("hex")}`,
      by: agent,
      ...named,
      now: context.now.toISOString(),
      changedFiles,
      newWords:
        open !== undefined && (await givesNewWords(ledger, open, asked, context.environment)),
    };
    return (latest) => askOwner(latest, question);
  }
  // With no --to, `askWork` asks one step up, so the CLI keeps no rule of its own for it.
  const asked = to === undefined ? {} : { to: { ...agent, agentId: to } };
  return (latest) => askWork(latest, { itemId, by: agent, ...asked, changedFiles });
};

function namedItem(context: Context): string {
  if (context.item === undefined) throw new WorkUsageError("Name the work with <item-id>.");
  return context.item;
}

const giveBack: Action = async (context, ledger) => {
  const itemId = namedItem(context);
  const record = ledger.records.get(itemId);
  // A fix the result does not name is named by whoever sends it back. The rules count any other
  // commit as something new, so only one that is new reaches them.
  const commit = await sentBackCommit(context, ledger, record, await resultCommit(context));
  const owner = await delegateOf(context, ledger, itemId);
  return (latest) => {
    if (latest.records.get(itemId)?.revision !== record?.revision) throw new WorkChangedMeanwhile();
    return returnWork(latest, {
      itemId,
      by: context.caller.agent,
      ownerDelegate: owner.delegate,
      turnItemId: turnItemOf(context, latest),
      commit,
    });
  };
};

const drop: Action = async (context, ledger) => {
  const itemId = namedItem(context);
  const owner = await delegateOf(context, ledger, itemId);
  return (latest) => {
    if (!owner.current(latest)) throw new WorkChangedMeanwhile();
    return dropWork(latest, {
      itemId,
      by: context.caller.agent,
      ownerDelegate: owner.delegate,
      aside: context.values.aside === true,
      turnItemId: turnItemOf(context, latest),
    });
  };
};

/** pli_a0cabb24: the records that bring the agent back for the next steps its message states. */
const stepsCaller = (context: Context): NextStepsCaller => ({
  agent: context.caller.agent,
  sessionDigest: context.caller.sessionDigest,
  turnItem: (ledger) => turnItemOf(context, ledger),
});

/**
 * The actions that change a record with one move; `wait` may start a runner first, and `installed`
 * records a run beside the records (ADR-0851).
 */
export type MoveAction = Exclude<WorkAction, "wait" | "installed" | "tested">;

const ACTIONS: Readonly<Record<MoveAction, Action>> = {
  assign,
  done,
  ask,
  return: giveBack,
  drop,
  next: async (context) => nameNextSteps(stepsCaller(context), context.next ?? []),
};

/**
 * What a command keeps beside the records before its move is written, such as an answer's words
 * (pli_d1c21572): it runs on the move decided from the latest read, so what it keeps is in place
 * before any reader sees the move.
 */
export type BeforeMove = (move: Extract<WorkMove, { ok: true }>) => Promise<void>;

/** What a command says with its move: kept before it is written, and taken back when it is not. */
export interface MoveWords {
  readonly keep: BeforeMove;
  /** Never throws: why the move was not written is the command's answer, not why words stayed. */
  readonly forget: () => Promise<void>;
}

export async function change(
  context: Context,
  action: MoveAction,
  words: MoveWords,
): Promise<WorkMove> {
  for (let attempt = 1; ; attempt += 1) {
    // A move that starts over decides its rule results again from the records it reads.
    clearRulePoints(context.rulePoints);
    const ledger = readActiveWorkLedger(context.storage);
    const decided = await ACTIONS[action](context, ledger);
    // A move that names its next steps names them in the same write (pli_a0cabb24).
    const decide = decideWithSteps(action, decided, stepsCaller(context), context.next);
    try {
      return await writeWithWords(context, decide, words);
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

/**
 * Decides the move from the latest records, keeps its words, and writes it, while no other command
 * of the project does (pli_37505f40): one that lost to another is refused before it keeps any words.
 * One that ends after it kept them takes them back before the next command keeps its own.
 */
function writeWithWords(context: Context, decide: Decide, words: MoveWords): Promise<WorkMove> {
  const { storage, environment, now, executedBy } = context;
  return withWorkMoveLock(storage.manifest.projectId, environment, async () => {
    try {
      const planned = decide(readActiveWorkLedger(storage));
      if (planned.ok && planned.events.length > 0) await words.keep(planned);
      const stamp = { now: now.toISOString(), executedBy };
      return moveWork(storage, asPlanned(decide, planned), stamp);
    } catch (error) {
      await words.forget();
      throw error;
    }
  });
}

/**
 * The move only as its words were kept for it: one that changes other records, or leaves them at other
 * revisions, starts over, so nothing is written beside a revision the move did not write.
 */
function asPlanned(decide: Decide, planned: WorkMove): Decide {
  return (latest) => {
    const move = decide(latest);
    if (changedTo(move) !== changedTo(planned)) throw new WorkChangedMeanwhile();
    return move;
  };
}

/** Each record a move changes, at the revision it leaves it; a refusal by its code. */
const changedTo = (move: WorkMove): string =>
  move.ok
    ? move.events
        .flatMap((event) =>
          event.type === "plan.work.changed"
            ? [`${event.payload.record.itemId}@${event.payload.record.revision}`]
            : [],
        )
        .join(" ")
    : `refused ${move.code}`;
