// ADR-0966: the owner rules a commit's text is judged against: those in force whose profile leaves
// them to a `review`, chosen for each file by scope as delivery chooses them for a written file. A
// rule for every action is judged with the turn's words, not here.
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import { knowledgeRuleBlock } from "@lervo/repository-knowledge";
import {
  readDeliverableKnowledgeRules,
  type WrittenRule,
} from "@lervo/repository-knowledge-runtime";

import { rulesSelectedBy } from "./turn-judgment-rules.js";

/**
 * The rules that cover any of `paths`, each with the paths it covers. It rejects when a rule cannot
 * be read, since a file is never judged against part of its rules.
 */
export async function writtenTextRules(input: {
  evidenceRoot: string;
  executionRoot: string;
  paths: readonly string[];
}): Promise<WrittenRule[]> {
  const storage = await openReadOnlyKnowledgeStoreStorage(input.evidenceRoot);
  try {
    const read = await readDeliverableKnowledgeRules(storage, input.executionRoot);
    if (read.emptyHost || read.unreadable.length > 0)
      throw new Error("The owner rules could not all be read.");
    const reviewed = read.rules.filter((rule) =>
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
  } finally {
    await storage.close().catch(() => undefined);
  }
}
