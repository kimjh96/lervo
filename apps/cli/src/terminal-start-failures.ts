// What a session's or subagent's start says when a part of it could not be brought. A start never
// blocks its session, so each part fails apart; a part that failed is named with its code and the
// command that reads it, and the session never takes its absence for "there was none".
import { terminalHookFailureRecord } from "./terminal-failure-cause.js";
import { NoEnclosingRepositoryError } from "./terminal-repository-root.js";

const READ_RULES =
  "Read the owner rules now with `lervo knowledge rules` and `lervo knowledge rules show <rule-id>`.";
const READ_WORKSTREAM = "Read the workstream with `lervo workstream current --context`.";
const READ_WORK = "Read your work with `lervo work list`.";

/** The parts of a start that fail apart: what each is, and how the session gets it instead. */
const PARTS = {
  repository: {
    failed: "find this session's repository",
    next: `Nothing of it is in this answer. ${READ_RULES} ${READ_WORKSTREAM} ${READ_WORK}`,
  },
  knowledge: { failed: "deliver knowledge", next: READ_RULES },
  base: { failed: "read the base context", next: `Read \`AGENTS.md\`. ${READ_WORKSTREAM}` },
  policy: {
    failed: "read the repository's publication policy",
    next: "Read `.lervo/knowledge/policy.yaml`.",
  },
  workstream: { failed: "read the workstream", next: READ_WORKSTREAM },
  agent: { failed: "find which agent this session runs as", next: READ_WORK },
  earlier_context: {
    failed: "carry the context of your earlier session into this one",
    next: `Its last summary and your last turns are not here: what you promised, and what you were told not to do, may be missing. ${READ_WORK}`,
  },
  resume: { failed: "restore what this session was doing", next: READ_WORK },
  new_instructions: {
    failed: "read the instructions written since this folder's commit",
    next: "Before work that `AGENTS.md` covers, read it on the base branch too.",
  },
  room: { failed: "read this conversation's room", next: READ_WORK },
  epoch: {
    failed: "replace the record of this session's earlier start",
    next: "Rules this start printed can come again with the next calls.",
  },
} as const;

export type TerminalStartPart = keyof typeof PARTS;

/**
 * A part of a start that could not be brought, under the closed reason it failed for, or under the
 * failure's own code when that reason names nothing.
 */
export interface TerminalStartFailure {
  readonly part: TerminalStartPart;
  readonly code: string;
}

export const terminalStartFailure = (
  part: TerminalStartPart,
  error: unknown,
): TerminalStartFailure => {
  const { failureReason, failureCause } = terminalHookFailureRecord(error);
  const code =
    failureReason === "unexpected_error" ? (failureCause?.code ?? failureReason) : failureReason;
  return { part, code };
};

/**
 * The failure of the look for the session's repository; null when the directory is in none, where a
 * start has nothing to bring.
 */
export const repositoryStartFailure = (error: unknown): TerminalStartFailure | null =>
  error instanceof NoEnclosingRepositoryError ? null : terminalStartFailure("repository", error);

/** The line that says what a start could not bring, why, and what to do instead. */
export function startFailureLine({ part, code }: TerminalStartFailure): string {
  const { failed, next } = PARTS[part];
  return `${code}: Lervo could not ${failed} at this start. ${next}`;
}

/** What a start's answer calls these lines when it has no room for them. */
export const START_FAILURES_NAME = "what this start could not bring";

/** The lines of `failures`, one each; null when there is none. */
export const startFailureLines = (failures: readonly TerminalStartFailure[]): string | null =>
  failures.length === 0 ? null : failures.map(startFailureLine).join("\n");
