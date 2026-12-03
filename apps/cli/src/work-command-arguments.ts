// The arguments of `lervo work` (ADR-0700): what each action takes, and the usage it answers with.
import { parseArgs } from "node:util";

import { MAXIMUM_WAIT_MINUTES, type WorkVerdict } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";

export const workUsage = [
  "  lervo work list [--root <path>] [--json]",
  "  lervo work assign --to <agent-id> --title <text> --done-when <text> [--parent <item-id>] [--after <item-id>]... [--reviews <item-id>] [--in <workspace-id>] [--root <path>] [--json]",
  "  lervo work assign <item-id> --to <agent-id> [--in <workspace-id>] [--root <path>] [--json]   (hands the work over)",
  "  lervo work done [<item-id>] [--commit <sha> [--branch <name>]] [--approve | --problem] [--root <path>] [--json]",
  "  lervo work ask [<item-id>] [--to <agent-id|owner>] [--root <path>] [--json]",
  "  lervo work return <item-id> [--commit <sha> [--branch <name>]] [--root <path>] [--json]",
  "  lervo work drop <item-id> [--aside] [--root <path>] [--json]",
  `  lervo work wait [<item-id>] --pr <number> [--minutes <1-${MAXIMUM_WAIT_MINUTES}>] [--root <path>] [--json]   (before ending a turn while a background watch runs on your pull request's checks)`,
  "    The caller is the session's agent, never a flag. Without <item-id>, done and ask mean the work this turn is for.",
  "    New work goes under --parent, or under your record that --reviews or --after names; otherwise it is work of its own.",
].join("\n");

export const ITEM_ID = /^pli_[a-f0-9]{24}$/u;
export const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
export const WORKSPACE_ID = /^wsp_[a-f0-9]{24}$/u;
/** The longest `--title` and `--done-when` an event holds. */
export const MAXIMUM_WORK_LINE = 240;

/** Whether an event holds it as a title or as when the work is finished. */
export const isWorkLine = (text: string): boolean =>
  text !== "" && text.length <= MAXIMUM_WORK_LINE && !/[\r\n]/u.test(text);
/**
 * A command line `lervo work` does not take. With `--json` it is one error envelope whose code is
 * `work_usage`, like every other refusal; as text it is the message and the usage.
 */
export class WorkUsageError extends CommandFailure {
  constructor(message: string, options?: ErrorOptions) {
    super("work_usage", message, {}, options);
    this.name = "WorkUsageError";
  }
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
      parent: { type: "string" },
      after: { type: "string", multiple: true },
      reviews: { type: "string" },
      commit: { type: "string" },
      branch: { type: "string" },
      approve: { type: "boolean" },
      problem: { type: "boolean" },
      aside: { type: "boolean" },
      pr: { type: "string" },
      minutes: { type: "string" },
      root: { type: "string" },
      json: { type: "boolean" },
    },
  });
}
export type WorkValues = ReturnType<typeof parseWorkArguments>["values"];
type Option = Exclude<keyof WorkValues, "root" | "json">;

export type WorkAction = "assign" | "done" | "ask" | "return" | "drop" | "wait";

const OPTIONS: Readonly<Record<WorkAction | "list", readonly Option[]>> = {
  list: [],
  assign: ["to", "in", "title", "done-when", "parent", "after", "reviews"],
  done: ["commit", "branch", "approve", "problem"],
  ask: ["to"],
  return: ["commit", "branch"],
  drop: ["aside"],
  wait: ["pr", "minutes"],
};

export function checkWorkArguments(
  action: string | undefined,
  positionals: string[],
  values: WorkValues,
): void {
  if (action === undefined || !Object.hasOwn(OPTIONS, action))
    throw new WorkUsageError(
      "Specify a work action: list, assign, done, ask, return, drop, or wait.",
    );
  if (positionals.length > (action === "list" ? 1 : 2))
    throw new WorkUsageError(`${action} takes ${action === "list" ? "no" : "one"} <item-id>.`);
  if (positionals[1] !== undefined && !ITEM_ID.test(positionals[1]))
    throw new WorkUsageError(`"${positionals[1]}" is not the ID of work.`);
  const allowed: readonly string[] = [...OPTIONS[action as WorkAction], "root", "json"];
  const other = Object.keys(values).find((name) => !allowed.includes(name));
  if (other !== undefined) throw new WorkUsageError(`${action} takes no --${other}.`);
}

export function lineOf(value: string | undefined, option: string): string {
  const text = value?.trim() ?? "";
  if (!isWorkLine(text))
    throw new WorkUsageError(`${option} is one line of 1 to ${MAXIMUM_WORK_LINE} characters.`);
  return text;
}

export function verdictOf(values: WorkValues): WorkVerdict | null {
  if (values.approve === true && values.problem === true)
    throw new WorkUsageError("Give one of --approve and --problem.");
  return values.approve === true ? "approve" : values.problem === true ? "problem" : null;
}

/** A whole number from 1 to `maximum`, as `option` gives it. */
function countOf(value: string | undefined, option: string, maximum: number): number {
  const number = value === undefined || !/^[1-9][0-9]{0,9}$/u.test(value) ? NaN : Number(value);
  if (!(number <= maximum))
    throw new WorkUsageError(`${option} is a whole number from 1 to ${maximum}.`);
  return number;
}

/** The pull request `wait` names, and how many minutes it waits at most. */
export function waitOf(values: WorkValues): { pullRequest: number; minutes: number } {
  const pullRequest = countOf(values.pr, "--pr", 2_147_483_647);
  const { minutes } = values;
  return {
    pullRequest,
    minutes:
      minutes === undefined
        ? MAXIMUM_WAIT_MINUTES
        : countOf(minutes, "--minutes", MAXIMUM_WAIT_MINUTES),
  };
}
