// ADR-0728: the owner rules placed in `every_reply` end each prompt answer and each pre-tool
// answer, after all other Lervo context, in every session whether or not its launch carried a
// session block. They come from the same built set the part handlers of ADR-0719 read, so a hook
// never carries part of them: a set that cannot be read or built ends the answer with nothing.
// ADR-0822: the prompt answer carries them in full, a tool answer by title.
import {
  everyReplyEnding,
  type EveryReplyEnding,
  type EveryReplyEndingForm,
} from "@lervo/repository-knowledge";

import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import {
  loadRepositoryRuleSet,
  type RepositoryRuleSetPorts,
} from "./terminal-repository-rule-set.js";

/** How long an answer waits for its ending; the set is one file read on the usual path. */
export const EVERY_REPLY_ENDING_BUDGET_MS = 1500;

/** What a deadline that ended the reading names. */
const EVERY_REPLY_ENDING_STAGE = "every_reply_rules";

/** An answer's ending and the knowledge version its rules were read at, which its record names. */
export interface LoadedEveryReplyEnding extends EveryReplyEnding {
  version: number;
}

/** Which answer's ending to read: `hook` names it where a set not found as built is recorded. */
interface EveryReplyEndingInput {
  evidenceRoot: string;
  executionRoot: string;
  hook: string;
  form: EveryReplyEndingForm;
  now: Date;
}

/**
 * The ending of `input`'s answer, or null when no rule is placed in `every_reply`. Rejects when the
 * set could not be read or built: what is not known is never "no rule placed".
 */
export async function readEveryReplyEnding(
  input: EveryReplyEndingInput,
  ports?: RepositoryRuleSetPorts,
): Promise<LoadedEveryReplyEnding | null> {
  const { set } = await loadRepositoryRuleSet(input, ports);
  if (set === null) throw new Error("The owner rule set could not be read or built.");
  const ending = everyReplyEnding(set, input.form);
  return ending === null ? null : { ...ending, version: set.version };
}

/**
 * What ends an answer of `hook` in the checkout at `executionRoot`, in `form`, or null
 * when no rule is placed in `every_reply` or the set could not be read in time: by `deadline`, on
 * the clock of `performance.now()`, or within the ending's own budget. Never throws.
 */
export function everyReplyEndingFor(
  input: EveryReplyEndingInput & { deadline?: number },
  ports?: RepositoryRuleSetPorts,
): Promise<LoadedEveryReplyEnding | null> {
  return withinTerminalDeadline(
    input.deadline ?? performance.now() + EVERY_REPLY_ENDING_BUDGET_MS,
    EVERY_REPLY_ENDING_STAGE,
    () => readEveryReplyEnding(input, ports),
  ).catch(() => null);
}

/**
 * The ending `reading` brings, for an answer that is otherwise ready: it waits the ending's own
 * budget and no longer. A prompt's rules are read from its start until its hook's deadline, so an
 * answer that comes late, prepared or not, has them even where the read took longer than that.
 */
export function everyReplyEndingInTime(
  reading: Promise<LoadedEveryReplyEnding | null>,
): Promise<LoadedEveryReplyEnding | null> {
  return withinTerminalDeadline(
    performance.now() + EVERY_REPLY_ENDING_BUDGET_MS,
    EVERY_REPLY_ENDING_STAGE,
    () => reading,
  ).catch(() => null);
}

/**
 * How long the ending is that `reading` brings, without waiting for it: one not read yet counts as
 * nothing, and the answer makes room for it when it comes (ADR-1101).
 */
export async function everyReplyEndingCharacters(
  reading: Promise<LoadedEveryReplyEnding | null>,
): Promise<number> {
  const ending = await Promise.race([reading, Promise.resolve(null)]).catch(() => null);
  return ending?.text.length ?? 0;
}

/** The titles that end a tool answer in the checkout at `workingDirectory`, or null. Never throws. */
export function everyReplyEndingAt(
  workingDirectory: string,
  hook: string,
  now: Date,
): Promise<LoadedEveryReplyEnding | null> {
  return resolveTerminalRoots(workingDirectory).then(
    ({ evidenceRoot, executionRoot }) =>
      everyReplyEndingFor({ evidenceRoot, executionRoot, hook, form: "titles", now }),
    () => null,
  );
}

/** `text` with the ending after it, or `text` alone when there is none. */
export function endedWithEveryReplyRules(
  text: string,
  ending: Pick<EveryReplyEnding, "text"> | null,
): string {
  if (ending === null) return text;
  return text === "" ? ending.text : `${text}\n\n${ending.text}`;
}
