// The arguments of `lervo work` (ADR-0700): what each action takes, and the usage it answers with.
import { parseArgs } from "node:util";

import { messageText, type MessageId } from "@lervo/message-catalog";
import {
  MAXIMUM_HANDED_WAIT_HOURS,
  MAXIMUM_NEXT_STEPS,
  type WorkVerdict,
} from "@lervo/repository-knowledge";

import { CommandUsageError } from "./command-error-output.js";
import { EXCHANGE_CHARACTERS } from "./work-words-store.js";

/** What each action takes, as it is typed. */
const syntaxLines = (): readonly string[] => [
  "  lervo work list [--root <path>] [--json]",
  "  lervo work assign --to <agent-id> --title <text> --done-when <text> --from <message-id>|none [--message <text>] [--parent <item-id>] [--after <item-id>]... [--reviews <item-id>] [--in <workspace-id>] [--root <path>] [--json]",
  `  lervo work assign <item-id> --to <agent-id> [--message <text>] [--in <workspace-id>] [--root <path>] [--json]   ${messageText("workUsage.handsOver")}`,
  "  lervo work done [<item-id>] [--commit <sha> [--branch <name>]] [--approve | --problem <reason>] [--message <text>] [--rule-kept <rule-id>...] [--rule-violated <rule-id>...] [--learned <text>|none [--learned-kind <result|decision|feedback>] [--learned-path <path>...] [--learned-subject <subject> | --learned-new-subject <subject>]] [--root <path>] [--json]",
  "  lervo work ask [<item-id>] --question <text> [--to <agent-id>] [--learned <text>|none [--learned-kind <result|decision|feedback>] [--learned-path <path>...] [--learned-subject <subject> | --learned-new-subject <subject>]] [--root <path>] [--json]",
  "  lervo work ask [<item-id>] --to owner --title <text> [--question <text>] [--done-when <text>] [--learned <text>|none [--learned-kind <result|decision|feedback>] [--learned-path <path>...] [--learned-subject <subject> | --learned-new-subject <subject>]] [--root <path>] [--json]",
  "  lervo work return <item-id> [--answer <text> | --reason <text>] [--message <text>] [--commit <sha> [--branch <name>]] [--learned <text>|none [--learned-kind <result|decision|feedback>] [--learned-path <path>...] [--learned-subject <subject> | --learned-new-subject <subject>]] [--root <path>] [--json]",
  "  lervo work drop <item-id> [--aside] [--message <text>] [--root <path>] [--json]",
  "  lervo work wait [<item-id>] --run [--within <duration>] [--root <path>] [--json] -- <program> [<argument>...]",
  "  lervo work wait [<item-id>] --until <time> [--root <path>] [--json]",
  "  lervo work wait [<item-id>] --for <item-id> [--root <path>] [--json]",
  "  lervo work wait [<item-id>] --landed <commit> [--root <path>] [--json]",
  "  lervo work next <item-id>... | none [--root <path>] [--json]",
  "  lervo work installed [<item-id>] --check <check-id> [--root <path>] -- <lervo argument>...",
  "  lervo work tested [<item-id>] --check <check-id> [--root <path>] -- <program> [<argument>...]",
];

/** What the usage says under the syntax, in this order. */
const USAGE_NOTES = [
  "workUsage.note.caller",
  "workUsage.note.newWork",
  "workUsage.note.from",
  "workUsage.note.askOwner",
  "workUsage.note.next",
  "workUsage.note.wait",
  "workUsage.note.installed",
  "workUsage.note.tested",
  "workUsage.note.message",
  "workUsage.note.problem",
  "workUsage.note.answer",
  "workUsage.note.question",
  "workUsage.note.reason",
  "workUsage.note.ruleResults",
  "workUsage.note.learned",
] as const satisfies readonly MessageId[];

/** The usage of `lervo work`, made when it is shown: no other command pays for its messages. */
export const workUsage = (): string =>
  [
    ...syntaxLines(),
    ...USAGE_NOTES.map(
      (id) => `    ${messageText(id, { maximumHours: MAXIMUM_HANDED_WAIT_HOURS })}`,
    ),
  ].join("\n");

export const ITEM_ID = /^pli_[a-f0-9]{24}$/u;
export const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
export const WORKSPACE_ID = /^wsp_[a-f0-9]{24}$/u;
/** The longest `--title` and `--done-when` an event holds. */
export const MAXIMUM_WORK_LINE = 240;

/** The most characters of `--question`: what one exchange keeps, with a title and its line end. */
const QUESTION_CHARACTERS = EXCHANGE_CHARACTERS - MAXIMUM_WORK_LINE - 1;

/** Whether an event holds it as a title or as when the work is finished. */
export const isWorkLine = (text: string): boolean =>
  text !== "" && text.length <= MAXIMUM_WORK_LINE && !/[\r\n]/u.test(text);
/**
 * A command line `lervo work` does not take. With `--json` it is one error envelope whose code is
 * `work_usage`, like every other refusal; as text the usage follows it.
 */
export class WorkUsageError extends CommandUsageError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, { ...options, code: "work_usage" });
    this.name = "WorkUsageError";
  }
}

/** The arguments before `--`, and the program after it that `wait --run` hands Lervo. */
export function splitProgram(args: readonly string[]): {
  readonly head: string[];
  readonly program: string[];
} {
  const dash = args.indexOf("--");
  return dash < 0
    ? { head: [...args], program: [] }
    : { head: args.slice(0, dash), program: args.slice(dash + 1) };
}

export function parseWorkArguments(args: string[]) {
  try {
    return parseOptions(args);
  } catch (error) {
    // `parseArgs` throws a TypeError for an unknown option or a missing value.
    if (error instanceof TypeError) throw new WorkUsageError(error.message, { cause: error });
    throw error;
  }
}

function parseOptions(args: string[]) {
  return parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      to: { type: "string" },
      in: { type: "string" },
      title: { type: "string" },
      "done-when": { type: "string" },
      from: { type: "string" },
      parent: { type: "string" },
      after: { type: "string", multiple: true },
      reviews: { type: "string" },
      commit: { type: "string" },
      branch: { type: "string" },
      approve: { type: "boolean" },
      problem: { type: "string" },
      message: { type: "string" },
      answer: { type: "string" },
      question: { type: "string" },
      reason: { type: "string" },
      aside: { type: "boolean" },
      run: { type: "boolean" },
      within: { type: "string" },
      until: { type: "string" },
      for: { type: "string" },
      landed: { type: "string" },
      check: { type: "string" },
      learned: { type: "string" },
      "learned-kind": { type: "string" },
      "learned-path": { type: "string", multiple: true },
      "learned-subject": { type: "string" },
      "learned-new-subject": { type: "string" },
      next: { type: "string", multiple: true },
      "rule-kept": { type: "string", multiple: true },
      "rule-violated": { type: "string", multiple: true },
      root: { type: "string" },
      json: { type: "boolean" },
    },
  });
}
export type WorkValues = ReturnType<typeof parseWorkArguments>["values"];
type Option = Exclude<keyof WorkValues, "root" | "json">;

/** In `--next` on an assign that creates work: that work. */
export const NEW_STEP = "new";

export type WorkAction =
  "assign" | "done" | "ask" | "return" | "drop" | "next" | "wait" | "installed" | "tested";

const LEARNED: readonly Option[] = [
  "learned",
  "learned-kind",
  "learned-path",
  "learned-subject",
  "learned-new-subject",
];

const OPTIONS: Readonly<Record<WorkAction | "list", readonly Option[]>> = {
  list: [],
  assign: [
    "to",
    "in",
    "title",
    "done-when",
    "from",
    "parent",
    "after",
    "reviews",
    "message",
    "next",
  ],
  done: [
    "commit",
    "branch",
    "approve",
    "problem",
    "message",
    "rule-kept",
    "rule-violated",
    "next",
    ...LEARNED,
  ],
  ask: ["to", "title", "question", "done-when", "next", ...LEARNED],
  return: ["answer", "reason", "message", "commit", "branch", "next", ...LEARNED],
  drop: ["aside", "message", "next"],
  next: [],
  wait: ["run", "within", "until", "for", "landed"],
  installed: ["check"],
  tested: ["check"],
};

/** `none`, or the records named as next steps; undefined when none were named (pli_a0cabb24). */
export function nextStepsOf(action: string, positionals: string[], values: WorkValues) {
  const named = action === "next" ? positionals.slice(1) : values.next;
  if (named === undefined) return undefined;
  if (named.length === 0) throw new WorkUsageError(messageText("workUsage.nextStepsMissing"));
  if (named.includes("none")) {
    if (named.length > 1) throw new WorkUsageError(messageText("workUsage.noneAlone"));
    return [];
  }
  // `new` is the record this assign creates, whose ID the command makes (Orin, #1252).
  const creates = action === "assign" && values.title !== undefined;
  const bad = named.find((itemId) => !ITEM_ID.test(itemId) && !(itemId === NEW_STEP && creates));
  if (bad !== undefined)
    throw new WorkUsageError(
      bad === NEW_STEP
        ? messageText("workUsage.newStepWithoutTitle")
        : messageText("workUsage.notWorkId", { value: bad }),
    );
  if (new Set(named).size > MAXIMUM_NEXT_STEPS)
    throw new WorkUsageError(
      messageText("workUsage.nextStepsTooMany", { maximum: MAXIMUM_NEXT_STEPS }),
    );
  return named;
}

export function checkWorkArguments(
  action: string | undefined,
  positionals: string[],
  values: WorkValues,
): void {
  if (action === undefined || !Object.hasOwn(OPTIONS, action))
    throw new WorkUsageError(messageText("workUsage.actionUnknown"));
  if (action !== "next" && positionals.length > (action === "list" ? 1 : 2))
    throw new WorkUsageError(
      messageText("workUsage.itemCount", { action, items: action === "list" ? "none" : "one" }),
    );
  if (action !== "next" && positionals[1] !== undefined && !ITEM_ID.test(positionals[1]))
    throw new WorkUsageError(messageText("workUsage.notWorkId", { value: positionals[1] }));
  nextStepsOf(action, positionals, values);
  const allowed: readonly string[] = [...OPTIONS[action as WorkAction], "root", "json"];
  const other = Object.keys(values).find((name) => !allowed.includes(name));
  if (other !== undefined)
    throw new WorkUsageError(messageText("workUsage.optionNotTaken", { action, option: other }));
  // The program's own output is on stdout, so an envelope could not be the whole of it.
  const runs = action === "installed" || action === "tested";
  if (runs && values.json === true)
    throw new WorkUsageError(messageText("workUsage.jsonNotTaken", { action }));
  if (runs && values.check === undefined)
    throw new WorkUsageError(messageText("workUsage.checkMissing", { action }));
  checkLearned(action, values);
  if (action === "ask") askedWordsOf(values);
  if (action === "done") checkDoneNames(positionals[1], values);
  if (values.problem !== undefined) problemReasonOf(values.problem);
  if (values.answer !== undefined) answerTextOf(values.answer);
  if (values.reason !== undefined) returnReasonOf(values.reason);
  if (values.answer !== undefined && values.reason !== undefined)
    throw new WorkUsageError(messageText("workUsage.answerAndReason"));
  if (values.message !== undefined) messageTextOf(values.message);
}

/**
 * The reason of `--problem` (pli_58e7f215): what the worker reads as why the review sent the work
 * back, so a verdict without one is refused before anything changes.
 */
export function problemReasonOf(value: string): string {
  const reason = value.trim();
  if (reason === "" || [...reason].length > EXCHANGE_CHARACTERS)
    throw new WorkUsageError(
      messageText("workUsage.problemReason", { maximum: EXCHANGE_CHARACTERS }),
    );
  return reason;
}

/** The words of `--reason` (ADR-0895): what was wrong with the result, as its worker reads it. */
export function returnReasonOf(value: string): string {
  const reason = value.trim();
  if (reason === "" || [...reason].length > EXCHANGE_CHARACTERS)
    throw new WorkUsageError(
      messageText("workUsage.returnReason", { maximum: EXCHANGE_CHARACTERS }),
    );
  return reason;
}

/** The words of `--answer` (pli_d1c21572): what the asker reads as the answer. */
export function answerTextOf(value: string): string {
  const answer = value.trim();
  if (answer === "" || [...answer].length > EXCHANGE_CHARACTERS)
    throw new WorkUsageError(
      messageText("workUsage.answerWords", { maximum: EXCHANGE_CHARACTERS }),
    );
  return answer;
}

/** The words of `--message` (pli_50ee5baf): what the agent the change calls reads with the record. */
export function messageTextOf(value: string): string {
  const message = value.trim();
  if (message === "" || [...message].length > EXCHANGE_CHARACTERS)
    throw new WorkUsageError(
      messageText("workUsage.messageWords", { maximum: EXCHANGE_CHARACTERS }),
    );
  return message;
}

/** The words of `--question` (pli_eb6c143a): what the asked agent reads as the question. */
function questionTextOf(value: string): string {
  const question = value.trim();
  if (question === "" || [...question].length > QUESTION_CHARACTERS)
    throw new WorkUsageError(
      messageText("workUsage.questionWords", { maximum: QUESTION_CHARACTERS }),
    );
  return question;
}

/** What an `ask` says: its title for the owner, its question, or both. */
export interface AskedWords {
  readonly title: string | null;
  readonly question: string | null;
}

/**
 * The words an `ask` gives, checked before anything changes: one without any is refused, so typing
 * the command to read its usage never sends the turn's own work to whoever asked for it.
 */
export function askedWordsOf(values: WorkValues): AskedWords {
  const { title } = questionOf(values);
  const question = values.question === undefined ? null : questionTextOf(values.question);
  if (title === null && question === null)
    throw new WorkUsageError(messageText("workUsage.askEmpty"));
  return { title, question };
}

/** The options that say what came of the work a `done` ends. */
const OUTCOMES: readonly Option[] = ["commit", "approve", "problem", "learned"];

/**
 * A `done` names its work or says what came of it, checked before anything changes: typing the
 * command to read its usage never closes the turn's own work (pli_2de677af).
 */
function checkDoneNames(item: string | undefined, values: WorkValues): void {
  if (item === undefined && OUTCOMES.every((name) => values[name] === undefined))
    throw new WorkUsageError(messageText("workUsage.doneEmpty"));
}

/**
 * ADR-0726 decision 1: a result with a commit, and a fix sent back with one, say what was learned,
 * or `--learned none`; the other --learned options go only with --learned.
 */
function checkLearned(action: string, values: WorkValues): void {
  const verdict = values.approve === true || values.problem !== undefined;
  const due =
    values.commit !== undefined && ((action === "done" && !verdict) || action === "return");
  if (due && values.learned === undefined)
    throw new WorkUsageError(messageText("workUsage.learnedMissing"));
  const extra = LEARNED.find((name) => name !== "learned" && values[name] !== undefined);
  if (extra !== undefined && values.learned === undefined)
    throw new WorkUsageError(messageText("workUsage.learnedOptionAlone", { option: extra }));
  if (values["learned-subject"] !== undefined && values["learned-new-subject"] !== undefined)
    throw new WorkUsageError(messageText("workUsage.learnedSubjectTwice"));
}

export function lineOf(value: string | undefined, option: string): string {
  const text = value?.trim() ?? "";
  if (!isWorkLine(text))
    throw new WorkUsageError(
      messageText("workUsage.lineWords", { option, maximum: MAXIMUM_WORK_LINE }),
    );
  return text;
}

export function verdictOf(values: WorkValues): WorkVerdict | null {
  if (values.approve === true && values.problem !== undefined)
    throw new WorkUsageError(messageText("workUsage.approveAndProblem"));
  return values.approve === true ? "approve" : values.problem !== undefined ? "problem" : null;
}

/**
 * The question for the owner that `ask` names (pli_98646d07): `--title` and `--done-when` are taken
 * only with `--to owner`, and null means the record's own title or "The owner answers.".
 */
export function questionOf(values: WorkValues): {
  readonly title: string | null;
  readonly doneWhen: string | null;
} {
  const { to, title, "done-when": doneWhen } = values;
  if (to !== undefined && to !== "owner" && !AGENT_ID.test(to))
    throw new WorkUsageError(messageText("workUsage.askReceiver"));
  if (to !== "owner" && (title !== undefined || doneWhen !== undefined))
    throw new WorkUsageError(messageText("workUsage.ownerQuestionOptions"));
  return {
    title: title === undefined ? null : lineOf(title, "--title"),
    doneWhen: doneWhen === undefined ? null : lineOf(doneWhen, "--done-when"),
  };
}
