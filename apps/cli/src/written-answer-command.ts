// `lervo knowledge rules answer` (ADR-1013): what an agent says of a break of committed text it was
// told of. The answer is recorded and reviewed later by a session that did not write the text; it
// waits for no approval, and one left for later is held by an open work record.
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  answerWrittenBreak,
  updateWrittenRecord,
  type SpokenWrittenAnswer,
  type WrittenAnswerResult,
} from "@lervo/repository-knowledge-runtime";

import { CommandFailure, writeCommandError } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";
import { checkoutText } from "./written-answer-sources.js";
import { answeredRules } from "./written-check-rules.js";
import { holdingRecords } from "./written-work-records.js";

const MAXIMUM_WORDS = 600;
const MAXIMUM_SEE = 3;
const MAXIMUM_RULES = 2;
const LOCK_WAIT_MS = 2_000;

/** The command's own refusals: the arguments do not make an answer. */
const INVALID = "written_answer_invalid";

const REFUSED: Record<Exclude<WrittenAnswerResult, "recorded">, { code: string; words: string }> = {
  unknown_break: {
    code: "written_break_unknown",
    words: "This checkout's record holds no break with that ID.",
  },
  not_told: {
    code: "written_break_not_told",
    words: "That break was not sent back yet, so there is nothing to answer.",
  },
  already_closed: {
    code: "written_break_closed",
    words: "That break is already closed: corrected, cleared by a review, or its rule ended.",
  },
  already_judged: {
    code: "written_break_judged",
    words:
      "A review already found that the place breaks its rule. Correct it, or give --later an open work record that holds the correction.",
  },
};

const RECORDED: Record<SpokenWrittenAnswer["kind"], string> = {
  not_a_break: "a session that did not write the text reviews it against the rule",
  corrected: "a session that did not write the text checks that the break is gone",
  later: "it is held until that work record closes",
};

interface AnswerFlags {
  "not-a-break"?: string | undefined;
  corrected?: string | undefined;
  later?: string | undefined;
  see?: string[] | undefined;
  rule?: string[] | undefined;
}

function spokenAnswer(flags: AnswerFlags): SpokenWrittenAnswer {
  const { "not-a-break": notABreak, corrected, later, see = [], rule = [] } = flags;
  if ([notABreak, corrected, later].filter((value) => value !== undefined).length !== 1)
    throw new CommandFailure(
      INVALID,
      "Give one of --not-a-break <reason>, --corrected <how>, or --later <item-id>.",
    );
  if (later !== undefined) {
    if (see.length + rule.length > 0)
      throw new CommandFailure(INVALID, "--see and --rule go with --not-a-break or --corrected.");
    return { kind: "later", item: later };
  }
  const words = (notABreak ?? corrected ?? "").trim();
  if (words === "" || words.length > MAXIMUM_WORDS)
    throw new CommandFailure(INVALID, `Say why or how in 1 to ${MAXIMUM_WORDS} characters.`);
  if (see.length > MAXIMUM_SEE)
    throw new CommandFailure(INVALID, `Name at most ${MAXIMUM_SEE} files with --see.`);
  if (rule.length > MAXIMUM_RULES)
    throw new CommandFailure(INVALID, `Name at most ${MAXIMUM_RULES} other rules with --rule.`);
  return {
    kind: notABreak === undefined ? "corrected" : "not_a_break",
    words,
    see: [...new Set(see)],
    rules: [...new Set(rule)],
  };
}

/** Rejects a rule that is not in force here, or whose state cannot be read. */
async function checkRules(
  ruleIds: readonly string[],
  roots: { evidenceRoot: string; executionRoot: string },
): Promise<void> {
  if (ruleIds.length === 0) return;
  const rules = await answeredRules(roots).catch(() => {
    throw new CommandFailure(
      "written_answer_rules_unread",
      "The owner's rules could not be read, so nothing was recorded. Give the same answer again.",
    );
  });
  const ruleId = ruleIds.find((each) => !rules.has(each));
  if (ruleId !== undefined)
    throw new CommandFailure(
      "written_answer_rule_not_in_force",
      "--rule needs the full ID of an owner rule in force here. `lervo knowledge rules` lists them.",
      { ruleId },
    );
}

/** Rejects an answer that names a file, a rule, or a work record which cannot hold what it says. */
async function checkNamed(
  answer: SpokenWrittenAnswer,
  roots: { evidenceRoot: string; executionRoot: string },
): Promise<void> {
  if (answer.kind !== "later") {
    for (const path of answer.see)
      if ((await checkoutText(roots.executionRoot, path)) === null)
        throw new CommandFailure(
          "written_answer_file_unread",
          "--see names a file this checkout does not hold or cannot read.",
          { path },
        );
    await checkRules(answer.rules, roots);
    return;
  }
  const states = await holdingRecords(roots.evidenceRoot, [answer.item]);
  if (states === null)
    throw new CommandFailure(
      "written_answer_records_unknown",
      "This project's store keeps no work records, so none can hold the correction.",
    );
  if (states.get(answer.item) !== "open")
    throw new CommandFailure(
      "written_answer_record_not_open",
      "--later needs the full ID of an open work record. Open one with `lervo work assign`.",
    );
}

export async function runKnowledgeRuleAnswer(args: string[], io: CliIo): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        "not-a-break": { type: "string" },
        corrected: { type: "string" },
        later: { type: "string" },
        see: { type: "string", multiple: true },
        rule: { type: "string", multiple: true },
        root: { type: "string" },
      },
    });
    const [breakId, ...rest] = positionals;
    if (breakId === undefined || rest.length > 0)
      throw new CommandFailure(INVALID, "Name the ID of one break.");
    const answer = spokenAnswer(values);
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    await checkNamed(answer, roots);
    const result = await updateWrittenRecord<WrittenAnswerResult>(
      roots.evidenceRoot,
      roots.executionRoot,
      (current) => {
        if (current === null) return { record: null, result: "unknown_break" };
        const answered = answerWrittenBreak(current, breakId, answer, new Date());
        return {
          record: answered.record === current ? null : answered.record,
          result: answered.result,
        };
      },
      { waitMs: LOCK_WAIT_MS },
    );
    if (result !== "recorded")
      throw new CommandFailure(REFUSED[result].code, REFUSED[result].words);
    io.stdout(`Recorded the answer for ${breakId}: ${RECORDED[answer.kind]}.\n`);
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json: false });
    return 1;
  }
}
