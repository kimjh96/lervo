// ADR-0968: the owner rules a commit's text is judged against: those in force whose profile leaves
// them to a `review`, chosen for each file by scope as delivery chooses them for a written file. A
// rule for every action is judged with the turn's words, not here.
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import { knowledgeRuleBlock } from "@lervo/repository-knowledge";
import {
  readDeliverableKnowledgeRules,
  type WrittenRule,
} from "@lervo/repository-knowledge-runtime";

import type { WrittenCheckInput } from "./written-check-ask.js";
import { rulesSelectedBy } from "./turn-judgment-rules.js";

type RuleRoots = Pick<WrittenCheckInput, "evidenceRoot" | "executionRoot">;

/** The deliverable rules, read whole; it rejects when any of them cannot be read. */
async function readableRules({ evidenceRoot, executionRoot }: RuleRoots) {
  const storage = await openReadOnlyKnowledgeStoreStorage(evidenceRoot);
  try {
    const read = await readDeliverableKnowledgeRules(storage, executionRoot);
    if (read.emptyHost || read.unreadable.length > 0)
      throw new Error("The owner rules could not all be read.");
    return read.rules;
  } finally {
    await storage.close().catch(() => undefined);
  }
}

/** A rule as an answer to one of its breaks is reviewed against it. */
export interface AnsweredRule {
  text: string;
  /** The repository documents it names. */
  documents: readonly string[];
}

/** The whole text of each deliverable rule, by its ID. */
export async function answeredRules(roots: RuleRoots): Promise<Map<string, AnsweredRule>> {
  const rules = await readableRules(roots);
  return new Map(
    rules.map((rule) => [
      rule.ruleId,
      { text: knowledgeRuleBlock(rule), documents: rule.documents ?? [] },
    ]),
  );
}

/**
 * The rules that cover any of `paths`, each with the paths it covers. It rejects when a rule cannot
 * be read, since a file is never judged against part of its rules.
 */
export async function writtenTextRules(
  input: RuleRoots & { paths: readonly string[] },
): Promise<WrittenRule[]> {
  const reviewed = (await readableRules(input)).filter((rule) =>
    rule.enforcement?.points.some(({ point }) => point === "review"),
  );
  const covered = new Map<string, Set<string>>();
  for (const path of input.paths)
    for (const { ruleId } of rulesSelectedBy(reviewed, [{ kind: "written", paths: [path] }]))
      covered.set(ruleId, (covered.get(ruleId) ?? new Set()).add(path));
  return reviewed.flatMap((rule) => {
    const paths = covered.get(rule.ruleId);
    return paths === undefined
      ? []
      : [{ ruleId: rule.ruleId, text: knowledgeRuleBlock(rule), paths }];
  });
}
