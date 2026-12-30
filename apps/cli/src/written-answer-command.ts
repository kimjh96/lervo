// `lervo knowledge rules answer` (ADR-1020): what an agent says of a break of committed text it was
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

import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";
import { checkoutText } from "./written-answer-sources.js";
import { answeredRules } from "./written-check-rules.js";
import { heldBreak, type HeldBreak } from "./written-break-holder.js";
import { correctionCommit } from "./written-correction-commit.js";
import { holdingRecords } from "./written-work-records.js";

const MAXIMUM_WORDS = 600;
const MAXIMUM_SEE = 3;
const MAXIMUM_RULES = 2;
const LOCK_WAIT_MS = 2_000;

/** The command's own refusals: the arguments do not make an answer. */
const INVALID = "written_answer_invalid";

export const writtenAnswerUsage =
  "  lervo knowledge rules answer <break-id> (--not-a-break <reason> | --corrected <how> [--in <commit>] | --later <item-id>) [--see <path>]... [--rule <rule-id>]... [--root <path>]";

const INVALID_WORDS = {
  oneBreak: "Name the ID of one break.",
  oneKind: "Give one of --not-a-break <reason>, --corrected <how>, or --later <item-id>.",
  inCorrected: "--in goes with --corrected: it names the commit that holds the correction.",
  laterAlone: "--see and --rule go with --not-a-break or --corrected.",
  length: `Say why or how in 1 to ${MAXIMUM_WORDS} characters.`,
  see: `Name at most ${MAXIMUM_SEE} files with --see.`,
  rules: `Name at most ${MAXIMUM_RULES} other rules with --rule.`,
} as const;

/** Refusals of what an answer names: it cannot be read here, or cannot hold what is said. */
const NAMED = {
  rulesUnread: {
    code: "written_answer_rules_unread",
    words:
      "The owner's rules could not be read, so nothing was recorded. Give the same answer again.",
  },
  ruleNotInForce: {
    code: "written_answer_rule_not_in_force",
    words:
      "--rule needs the full ID of an owner rule in force here. `lervo knowledge rules` lists them.",
  },
  fileUnread: {
    code: "written_answer_file_unread",
    words: "--see names a file that the break's checkout does not hold or that cannot be read.",
  },
  commitUnknown: {
    code: "written_answer_commit_unknown",
    words: "--in names no commit that Git finds in this repository.",
  },
  commitBefore: {
    code: "written_answer_commit_before_break",
    words:
      "--in names the commit that wrote the break, or one before it. Name the commit that holds the correction.",
  },
  commitUnchanged: {
    code: "written_answer_commit_file_unchanged",
    words:
      "Nothing in the history of the commit --in names changed the break's file after the break. Name the commit that holds the correction.",
  },
  breaksUnread: {
    code: "written_answer_breaks_unread",
    words:
      "No checkout's record that could be read holds a break with that ID, and some could not be read, so nothing was recorded.",
  },
  recordsUnknown: {
    code: "written_answer_records_unknown",
    words: "This project's store keeps no work records, so none can hold the correction.",
  },
  recordNotOpen: {
    code: "written_answer_record_not_open",
    words: "--later needs the full ID of an open work record. Open one with `lervo work assign`.",
  },
} as const;

const REFUSED: Record<Exclude<WrittenAnswerResult, "recorded">, { code: string; words: string }> = {
  unknown_break: {
    code: "written_break_unknown",
    words: "No checkout's record in this project holds a break with that ID.",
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

const recordedWords = (breakId: string, kind: SpokenWrittenAnswer["kind"]): string =>
  `Recorded the answer for ${breakId}: ${RECORDED[kind]}.\n`;

const invalid = (why: keyof typeof INVALID_WORDS) =>
  new CommandUsageError(INVALID_WORDS[why], { code: INVALID });

const named = (what: keyof typeof NAMED, details?: Record<string, string>) =>
  new CommandFailure(NAMED[what].code, NAMED[what].words, details);

const refused = (result: keyof typeof REFUSED) =>
  new CommandFailure(REFUSED[result].code, REFUSED[result].words);

interface AnswerFlags {
  "not-a-break"?: string | undefined;
  corrected?: string | undefined;
  in?: string | undefined;
  later?: string | undefined;
  see?: string[] | undefined;
  rule?: string[] | undefined;
}

function spokenAnswer(flags: AnswerFlags): SpokenWrittenAnswer {
  const { "not-a-break": notABreak, corrected, in: commit, later, see = [], rule = [] } = flags;
  if ([notABreak, corrected, later].filter((value) => value !== undefined).length !== 1)
    throw invalid("oneKind");
  if (commit !== undefined && corrected === undefined) throw invalid("inCorrected");
  if (later !== undefined) {
    if (see.length + rule.length > 0) throw invalid("laterAlone");
    return { kind: "later", item: later };
  }
  const words = (notABreak ?? corrected ?? "").trim();
  if (words === "" || words.length > MAXIMUM_WORDS) throw invalid("length");
  if (see.length > MAXIMUM_SEE) throw invalid("see");
  if (rule.length > MAXIMUM_RULES) throw invalid("rules");
  const said = { words, see: [...new Set(see)], rules: [...new Set(rule)] };
  if (corrected === undefined) return { kind: "not_a_break", ...said };
  return { kind: "corrected", ...said, ...(commit === undefined ? {} : { correctedIn: commit }) };
}

/** Rejects a rule that is not in force here, or whose state cannot be read. */
async function checkRules(
  ruleIds: readonly string[],
  roots: { evidenceRoot: string; executionRoot: string },
): Promise<void> {
  if (ruleIds.length === 0) return;
  const rules = await answeredRules(roots).catch(() => {
    throw named("rulesUnread");
  });
  const ruleId = ruleIds.find((each) => !rules.has(each));
  if (ruleId !== undefined) throw named("ruleNotInForce", { ruleId });
}

/** Rejects an answer that names a file, a rule, or a work record which cannot hold what it says. */
async function checkNamed(
  answer: SpokenWrittenAnswer,
  { evidenceRoot, root }: { evidenceRoot: string; root: string },
): Promise<void> {
  if (answer.kind !== "later") {
    for (const path of answer.see)
      if ((await checkoutText(root, path)) === null) throw named("fileUnread", { path });
    await checkRules(answer.rules, { evidenceRoot, executionRoot: root });
    return;
  }
  const states = await holdingRecords(evidenceRoot, [answer.item]);
  if (states === null) throw named("recordsUnknown");
  if (states.get(answer.item) !== "open") throw named("recordNotOpen");
}

const CORRECTION_REFUSALS = {
  unknown: "commitUnknown",
  before_break: "commitBefore",
  file_unchanged: "commitUnchanged",
} as const;

/** The answer with the full hash of the commit it names. */
async function withCorrectionCommit(
  answer: SpokenWrittenAnswer,
  { item, root }: HeldBreak,
  namedIn: string,
): Promise<SpokenWrittenAnswer> {
  if (answer.kind !== "corrected" || answer.correctedIn === undefined) return answer;
  const found = await correctionCommit({ namedIn, root }, item, answer.correctedIn);
  if (found.status === "found") return { ...answer, correctedIn: found.commit };
  throw named(CORRECTION_REFUSALS[found.status], { commit: answer.correctedIn });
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
        in: { type: "string" },
        later: { type: "string" },
        see: { type: "string", multiple: true },
        rule: { type: "string", multiple: true },
        root: { type: "string" },
      },
    });
    const [breakId, ...rest] = positionals;
    if (breakId === undefined || rest.length > 0) throw invalid("oneBreak");
    const spoken = spokenAnswer(values);
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const { evidenceRoot, executionRoot } = roots;
    const look = await heldBreak(roots, breakId);
    if (look.held === null) {
      if (look.unreadable > 0) throw named("breaksUnread", { unreadable: String(look.unreadable) });
      throw refused("unknown_break");
    }
    const { checkout, root } = look.held;
    const answer = await withCorrectionCommit(spoken, look.held, executionRoot);
    await checkNamed(answer, { evidenceRoot, root });
    const result = await updateWrittenRecord<WrittenAnswerResult>(
      checkout.evidenceRoot,
      checkout.executionRoot,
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
    if (result !== "recorded") throw refused(result);
    io.stdout(recordedWords(breakId, answer.kind));
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json: false, usage: writtenAnswerUsage });
    return 1;
  }
}
