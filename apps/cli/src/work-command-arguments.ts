// The arguments of `lervo work` (ADR-0700): what each action takes, and the usage it answers with.
import { parseArgs } from "node:util";

import { MAXIMUM_NEXT_STEPS, type WorkVerdict } from "@lervo/repository-knowledge";

import { CommandUsageError } from "./command-error-output.js";
import { EXCHANGE_CHARACTERS } from "./work-words-store.js";

export const workUsage = [
  "  lervo work list [<item-id>] [--root <path>] [--json]",
  "  lervo work approved --commit <sha> [--root <path>] [--json]",
  "  lervo work assign --to <agent-id> --title <text> --done-when <text> --from <message-id>|none [--message <text>] [--parent <item-id>] [--after <item-id>]... [--reviews <item-id>] [--in <workspace-id>] [--root <path>] [--json]",
  "  lervo work assign <item-id> --to <agent-id> [--message <text>] [--in <workspace-id>] [--root <path>] [--json]   (hands the work over)",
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
  "    The caller is the session's agent, never a flag. Without <item-id>, done and ask mean the work this turn is for; such a done says what came of it with --commit, --approve, --problem, or --learned.",
  "    list shows your work. list <item-id> shows the whole text of a call for that work which your running turn was told without some of its words; it is kept until the turn ends.",
  "    New work goes under --parent, or under your record that --reviews or --after names; otherwise it is work of its own.",
  "    --from names the owner's message the new work comes from, the one whose words ask for it, so whoever does the work reads them; none says it comes from no message, or you cannot tell which. Without --from nothing is given, and the refusal lists the messages near the work; so does none until you were shown them, and the refusal gives the none:<value> to use then.",
  "    ask --to owner on your own work makes a question record; work assigned --after it starts when the owner answers.",
  "    next names the records that bring you back for each next step your last message states: work you hold, or work you gave out whose result comes back. Every move takes the same as --next <item-id>|none, and an assign with --title takes --next new for the work it creates; a turn that names none is held once at its end.",
  "    wait hands your work a wait that outlives your session: Lervo runs the program apart from it, such as a long",
  "    measurement or your own pull request's check watch, or waits for the time (a timestamp, or 90m or 2h). Your next",
  "    turn starts when it ends, within 24 hours; end your turn after it. --for makes your record wait for another",
  "    record it is not linked to, such as your merge for the release record: no step of rule 2 runs while it is open,",
  "    and your next turn starts when it ends (ADR-0737). --landed waits until the default branch holds that commit, as",
  "    of the last fetch, within 24 hours; Git must know the commit, and it must not be on the default branch yet.",
  "    installed runs this installed release of lervo with the arguments after -- and records the run, its release and the revision it was built from, as evidence for the installed_app check of the worker's role that --check names, on the work or on the work a review reviews; done judges that check from it (ADR-0851). A lervo that is not an installed release, or a check the role does not name, runs nothing.",
  "    tested runs the program after -- in your checkout and records the run, the commit HEAD names and whether the checkout stayed on it with no tracked file changed, as evidence for the tests check of the worker's role that --check names, on the work or on the work a review reviews; done judges that check from the latest unchanged run of the work's commit (ADR-0859). A checkout whose tracked files differ from HEAD, or a check the role does not name, runs nothing.",
  "    --message <text> is what the agent this change calls reads with the record, such as what the work is about or what came of it. Each agent it calls needs it, unless --problem, --answer, --question, or --reason reaches that agent: --problem reaches those the verdict calls for the problem, so work of another agent that the ended review makes ready needs --message beside it. The agent may start before your turn ends, so your last message does not go with it.",
  "    approved says whether a reviewer approved that very commit, on any record, with no reviewer's problem standing on it or on the work the approval reviews. It changes nothing, needs no session, and exits with 0 for either answer; with --json, read `approved`.",
  "    --problem <reason> sends the review back with why: the call to each worker it reaches carries that reason, apart from the rest of your turn's words.",
  "    --answer <text> answers a question another agent asked, and such a return needs it: the asker reads the answer wherever it reads the record, at once, apart from the rest of your turn's words.",
  "    --question <text> is what you ask, and an ask needs it: the asked agent reads it with the record at once. The owner's list shows the --title, so a question for the owner has one, and --question says the rest.",
  "    --reason <text> says why a result goes back, and a return of a result without --commit needs it: its worker reads it with the call, and keeps it as a lesson on the files it names (ADR-0895).",
  "    --rule-kept and --rule-violated name the owner rules with a review point that the verdict judged (ADR-0743); the day's rule report counts them. An approval names no violated rule.",
  "    --learned keeps what you learned or decided (ADR-0726) as the whole text of a lesson: a new one named from its files, or the one --learned-subject names, which it replaces; a result with --commit, and a fix sent back with --commit, need it or `--learned none`.",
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

/** The actions that only read the records. */
export type ReadAction = "list" | "approved";

const LEARNED: readonly Option[] = [
  "learned",
  "learned-kind",
  "learned-path",
  "learned-subject",
  "learned-new-subject",
];

const OPTIONS: Readonly<Record<WorkAction | ReadAction, readonly Option[]>> = {
  list: [],
  approved: ["commit"],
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
  if (named.length === 0) throw new WorkUsageError("Name each next step's record, or none.");
  if (named.includes("none")) {
    if (named.length > 1) throw new WorkUsageError("none goes alone.");
    return [];
  }
  // `new` is the record this assign creates, whose ID the command makes (Orin, #1252).
  const creates = action === "assign" && values.title !== undefined;
  const bad = named.find((itemId) => !ITEM_ID.test(itemId) && !(itemId === NEW_STEP && creates));
  if (bad !== undefined)
    throw new WorkUsageError(
      bad === NEW_STEP
        ? "--next new names the work an assign with --title creates."
        : `"${bad}" is not the ID of work.`,
    );
  if (new Set(named).size > MAXIMUM_NEXT_STEPS)
    throw new WorkUsageError(`Name at most ${MAXIMUM_NEXT_STEPS} next steps at once.`);
  return named;
}

export function checkWorkArguments(
  action: string | undefined,
  positionals: string[],
  values: WorkValues,
): void {
  if (action === undefined || !Object.hasOwn(OPTIONS, action))
    throw new WorkUsageError(
      "Specify a work action: list, approved, assign, done, ask, return, drop, next, wait, installed, or tested.",
    );
  if (action === "approved" && positionals.length > 1)
    throw new WorkUsageError("approved takes no <item-id>.");
  if (action !== "next" && positionals.length > 2)
    throw new WorkUsageError(`${action} takes one <item-id>.`);
  if (action !== "next" && positionals[1] !== undefined && !ITEM_ID.test(positionals[1]))
    throw new WorkUsageError(`"${positionals[1]}" is not the ID of work.`);
  nextStepsOf(action, positionals, values);
  const allowed: readonly string[] = [
    ...OPTIONS[action as WorkAction | ReadAction],
    "root",
    "json",
  ];
  const other = Object.keys(values).find((name) => !allowed.includes(name));
  if (other !== undefined) throw new WorkUsageError(`${action} takes no --${other}.`);
  // The program's own output is on stdout, so an envelope could not be the whole of it.
  const runs = action === "installed" || action === "tested";
  if (runs && values.json === true)
    throw new WorkUsageError(`${action} takes no --json: the program's own output is on stdout.`);
  if (runs && values.check === undefined)
    throw new WorkUsageError(
      `${action} takes --check <check-id>: the role check the run is evidence for.`,
    );
  checkLearned(action, values);
  if (action === "ask") askedWordsOf(values);
  if (action === "done") checkDoneNames(positionals[1], values);
  if (values.problem !== undefined) problemReasonOf(values.problem);
  if (values.answer !== undefined) answerTextOf(values.answer);
  if (values.reason !== undefined) returnReasonOf(values.reason);
  if (values.answer !== undefined && values.reason !== undefined)
    throw new WorkUsageError("Give one of --answer and --reason.");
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
      `--problem takes the reason, 1 to ${EXCHANGE_CHARACTERS} characters: what is wrong and what would fix it.`,
    );
  return reason;
}

/** The words of `--reason` (ADR-0895): what was wrong with the result, as its worker reads it. */
export function returnReasonOf(value: string): string {
  const reason = value.trim();
  if (reason === "" || [...reason].length > EXCHANGE_CHARACTERS)
    throw new WorkUsageError(
      `--reason takes the reason, 1 to ${EXCHANGE_CHARACTERS} characters: what is wrong and what would fix it.`,
    );
  return reason;
}

/** The words of `--answer` (pli_d1c21572): what the asker reads as the answer. */
export function answerTextOf(value: string): string {
  const answer = value.trim();
  if (answer === "" || [...answer].length > EXCHANGE_CHARACTERS)
    throw new WorkUsageError(
      `--answer takes the answer, 1 to ${EXCHANGE_CHARACTERS} characters: what the asker reads.`,
    );
  return answer;
}

/** The words of `--message` (pli_50ee5baf): what the agent the change calls reads with the record. */
export function messageTextOf(value: string): string {
  const message = value.trim();
  if (message === "" || [...message].length > EXCHANGE_CHARACTERS)
    throw new WorkUsageError(
      `--message takes the message, 1 to ${EXCHANGE_CHARACTERS} characters: what the called agent reads.`,
    );
  return message;
}

/** The words of `--question` (pli_eb6c143a): what the asked agent reads as the question. */
function questionTextOf(value: string): string {
  const question = value.trim();
  if (question === "" || [...question].length > QUESTION_CHARACTERS)
    throw new WorkUsageError(
      `--question takes the question, 1 to ${QUESTION_CHARACTERS} characters: what the asked agent reads.`,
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
    throw new WorkUsageError(
      "Say what you ask with --question <text>, or with --to owner --title <text>; nothing was asked.",
    );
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
    throw new WorkUsageError(
      "Name the work that is done with <item-id>, or say what came of it with --commit, --approve, --problem, or --learned <text>|none; nothing was closed.",
    );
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
    throw new WorkUsageError(
      "Say what you learned or decided with --learned <text>, or --learned none.",
    );
  const extra = LEARNED.find((name) => name !== "learned" && values[name] !== undefined);
  if (extra !== undefined && values.learned === undefined)
    throw new WorkUsageError(`--${extra} goes with --learned.`);
  if (values["learned-subject"] !== undefined && values["learned-new-subject"] !== undefined)
    throw new WorkUsageError("Give one of --learned-subject and --learned-new-subject.");
}

export function lineOf(value: string | undefined, option: string): string {
  const text = value?.trim() ?? "";
  if (!isWorkLine(text))
    throw new WorkUsageError(`${option} is one line of 1 to ${MAXIMUM_WORK_LINE} characters.`);
  return text;
}

export function verdictOf(values: WorkValues): WorkVerdict | null {
  if (values.approve === true && values.problem !== undefined)
    throw new WorkUsageError("Give one of --approve and --problem.");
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
    throw new WorkUsageError("--to is `owner` or the ID of an agent above you.");
  if (to !== "owner" && (title !== undefined || doneWhen !== undefined))
    throw new WorkUsageError(
      "--title and --done-when name a question for the owner: add --to owner.",
    );
  return {
    title: title === undefined ? null : lineOf(title, "--title"),
    doneWhen: doneWhen === undefined ? null : lineOf(doneWhen, "--done-when"),
  };
}
