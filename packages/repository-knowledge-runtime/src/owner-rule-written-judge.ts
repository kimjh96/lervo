// ADR-0968: judges what a commit wrote against the owner rules that cover its files: one call for
// each part of the diff names the places, and an independent call decides each place. Code holds
// every answer to the diff and the rule's own text. A call that fails, and a check that cannot
// tell, is counted as not decided, never as kept.
import {
  OWNER_RULE_WRITTEN_MAXIMUM_BREAKS,
  ownerRuleWrittenCheckInstruction,
  ownerRuleWrittenCheckRequest,
  ownerRuleWrittenJudgmentInstruction,
  ownerRuleWrittenJudgmentRequest,
  parseOwnerRuleWrittenCheck,
  parseOwnerRuleWrittenJudgment,
  writtenParts,
  writtenQuote,
  type OwnerRuleTurnSubject,
  type OwnerRuleWrittenBreak,
  type OwnerRuleWrittenSubject,
  type OwnerRuleWrittenVerdict,
  type WrittenFile,
} from "@lervo/repository-knowledge";

import type { OwnerRuleTurnAsk } from "./owner-rule-turn-judge.js";

/** The most characters of diff one call reads. */
const PART_CHARACTERS = 24_000;
/** The most parts of one commit that are judged; the files past them are named as not read. */
const MAXIMUM_PARTS = 8;

/** A rule, and the paths of the commit's files that its scope covers. */
export interface WrittenRule extends OwnerRuleTurnSubject {
  paths: ReadonlySet<string>;
}

/** A break both calls confirmed. */
export interface ConfirmedWrittenBreak {
  rule: OwnerRuleTurnSubject;
  path: string;
  /** The fragment of one written line that shows it. */
  quote: string;
  ruleWords: string;
  reason: string;
}

export interface WrittenJudgment {
  breaks: ConfirmedWrittenBreak[];
  /** Files whose call failed; judging them again may read them. */
  failed: string[];
  /** Files too long to be read whole, which no later judgment reads either. */
  tooLong: string[];
  /** Places named as a break that the independent check cleared. */
  cleared: number;
  /** Places named and not checked, or whose check failed or could not tell. */
  undecided: number;
}

const flat = (text: string) => text.replace(/\s+/gu, " ").trim();

/** The rules that cover a file of the part, each with those files' positions. */
function partSubjects(
  rules: readonly WrittenRule[],
  files: readonly WrittenFile[],
): OwnerRuleWrittenSubject[] {
  return rules.flatMap(({ ruleId, text, paths }) => {
    const covered = files.flatMap(({ path }, at) => (paths.has(path) ? [at] : []));
    return covered.length === 0 ? [] : [{ ruleId, text, files: covered }];
  });
}

/** The named place as code can hold it to the diff and the rule, or null when it does not stand. */
function placeOf(
  named: OwnerRuleWrittenBreak,
  rules: readonly OwnerRuleWrittenSubject[],
  files: readonly WrittenFile[],
): { found: ConfirmedWrittenBreak; file: WrittenFile } | null {
  const rule = rules[named.rule];
  const file = files[named.file];
  if (rule === undefined || file === undefined || !rule.files.includes(named.file)) return null;
  const quote = writtenQuote(file.diff, named.quote);
  if (quote === null || !flat(rule.text).includes(flat(named.ruleWords))) return null;
  const { ruleId, text } = rule;
  const { ruleWords, reason } = named;
  return { found: { rule: { ruleId, text }, path: file.path, quote, ruleWords, reason }, file };
}

async function checked(
  { found, file }: NonNullable<ReturnType<typeof placeOf>>,
  ask: OwnerRuleTurnAsk,
): Promise<OwnerRuleWrittenVerdict> {
  const answer = await ask({
    stage: "check",
    systemPrompt: ownerRuleWrittenCheckInstruction,
    request: ownerRuleWrittenCheckRequest({ rule: found.rule, file, quote: found.quote }),
  });
  if (answer.status !== "answered") return "cannot_tell";
  try {
    return parseOwnerRuleWrittenCheck(answer.value);
  } catch {
    return "cannot_tell";
  }
}

async function judgePart(
  files: readonly WrittenFile[],
  rules: readonly WrittenRule[],
  ask: OwnerRuleTurnAsk,
): Promise<Omit<WrittenJudgment, "tooLong">> {
  const subjects = partSubjects(rules, files);
  const failed = {
    breaks: [],
    failed: files.map(({ path }) => path),
    cleared: 0,
    undecided: 0,
  };
  const answer = await ask({
    stage: "judge",
    systemPrompt: ownerRuleWrittenJudgmentInstruction,
    request: ownerRuleWrittenJudgmentRequest({ rules: subjects, files }),
  });
  if (answer.status !== "answered") return failed;
  let named: OwnerRuleWrittenBreak[];
  try {
    named = parseOwnerRuleWrittenJudgment(answer.value);
  } catch {
    return failed;
  }
  const places = named
    .slice(0, OWNER_RULE_WRITTEN_MAXIMUM_BREAKS)
    .flatMap((item) => placeOf(item, subjects, files) ?? []);
  const verdicts = await Promise.all(places.map((place) => checked(place, ask)));
  const count = (verdict: OwnerRuleWrittenVerdict) =>
    verdicts.filter((item) => item === verdict).length;
  return {
    breaks: places.flatMap(({ found }, at) => (verdicts[at] === "break" ? [found] : [])),
    failed: [],
    cleared: count("no_break"),
    // A place past the limit, or one that does not stand in the diff or the rule, was never decided.
    undecided: count("cannot_tell") + named.length - places.length,
  };
}

/** Judges one commit's files. A file no rule covers is not read, and no call is made for it. */
export async function judgeWrittenFiles(input: {
  files: readonly WrittenFile[];
  rules: readonly WrittenRule[];
  ask: OwnerRuleTurnAsk;
}): Promise<WrittenJudgment> {
  const covered = input.files.filter(({ path }) =>
    input.rules.some(({ paths }) => paths.has(path)),
  );
  const { parts, notRead } = writtenParts(covered, PART_CHARACTERS);
  const past = parts.slice(MAXIMUM_PARTS).flatMap((files) => files.map(({ path }) => path));
  const judged = await Promise.all(
    parts.slice(0, MAXIMUM_PARTS).map((files) => judgePart(files, input.rules, input.ask)),
  );
  const sum = (count: (part: (typeof judged)[number]) => number) =>
    judged.reduce((total, part) => total + count(part), 0);
  return {
    breaks: judged.flatMap((part) => part.breaks),
    failed: [...new Set(judged.flatMap((part) => part.failed))],
    tooLong: [...new Set([...notRead, ...past])],
    cleared: sum((part) => part.cleared),
    undecided: sum((part) => part.undecided),
  };
}
