import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  EvidenceWhenCited,
  lintRepositoryKnowledge,
  type LintPreparationCache,
} from "@lervo/repository-knowledge";
import { lintKnowledgeAuthorityAgreement } from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import { enclosingKnowledgeTransaction } from "./knowledge-materialization-wait.js";
import { unstoredPreparationCacheLine } from "./knowledge-query-output.js";
import { collectLocalKnowledgeSources } from "./knowledge-sources.js";
import { knowledgeUsage } from "./knowledge-usage.js";
import type { CliIo } from "./types.js";

/**
 * Where a lint reads the execution evidence: apart from its scan, once a citation asks for it, or
 * in its scan, for a caller whose plan already scanned the same with the evidence (ADR-1177).
 */
export type LintEvidence = "when_cited" | "in_the_scan";

/** `lervo knowledge lint`. */
export async function runKnowledgeLint(
  args: string[],
  io: CliIo,
  options: {
    /** Whether an open knowledge transaction runs this lint to verify itself. */
    insideTransaction: boolean;
    preparationCache: LintPreparationCache | undefined;
    /** Defaults to `when_cited`. */
    evidence: LintEvidence | undefined;
  },
): Promise<number> {
  let json = false;
  try {
    const parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: { root: { type: "string" }, json: { type: "boolean" } },
    });
    json = parsed.values.json === true;
    const repositoryRoot = resolve(io.cwd, parsed.values.root ?? ".");
    // The suite that verifies an effect reads the repository as that open transaction left it.
    const enclosing = options.insideTransaction ? enclosingKnowledgeTransaction() : null;
    const linted = await lintRepositoryKnowledge(repositoryRoot, {
      ...(options.evidence === "in_the_scan"
        ? { supplementalSources: await collectLocalKnowledgeSources(repositoryRoot) }
        : {
            evidence: new EvidenceWhenCited(repositoryRoot, () =>
              collectLocalKnowledgeSources(repositoryRoot),
            ),
          }),
      // Only a settled repository's readings are kept for the next lint and query (ADR-1058).
      ...(enclosing === null
        ? { preparationCache: options.preparationCache ?? "reuse" }
        : { allowTransactionPlanId: enclosing }),
    });
    // ADR-0687 authority precedence: compared only where this host has the project's store.
    const authority = await lintKnowledgeAuthorityAgreement(repositoryRoot);
    const result = {
      ...linted,
      valid: linted.valid && authority.every((issue) => issue.severity !== "error"),
      issues: [...linted.issues, ...authority],
    };
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify(result, null, 2)}\n`
        : `Repository knowledge lint: ${result.valid ? "passed" : "failed"} · concept ${result.checkedConcepts} · error ${result.issues.filter((item) => item.severity === "error").length} · warning ${result.issues.filter((item) => item.severity === "warning").length}\n${result.issues.map((item) => `  ${item.severity} [${item.code}] ${item.path}: ${item.message}`).join("\n")}${result.issues.length === 0 ? "" : "\n"}${(result.unstoredPreparationCaches ?? []).map((cache) => `${unstoredPreparationCacheLine(cache, "lint")}\n`).join("")}`,
    );
    return result.valid ? 0 : 1;
  } catch (error) {
    if (json) writeCommandError(io, error, { json });
    else writeCommandError(io, error, { usage: knowledgeUsage });
    return 1;
  }
}
