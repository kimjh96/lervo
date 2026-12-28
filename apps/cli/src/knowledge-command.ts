import { prefetchResidentProjections } from "./resident-projection-prefetch.js";
import { unstoredPreparationCacheLine } from "./knowledge-query-output.js";
import { runKnowledgeQuery } from "./knowledge-query-command.js";
import { runKnowledgeConvergenceCommand } from "./knowledge-convergence-command.js";
import { resolve } from "node:path";
import { runHostKnowledgeResidentsCommand } from "./knowledge-host-resident-command.js";
import { runKnowledgeWorkerCommand } from "./knowledge-worker-command.js";
import { parseArgs } from "node:util";
import { lintRepositoryKnowledge, type LintPreparationCache } from "@lervo/repository-knowledge";
import { collectLocalKnowledgeSources } from "./knowledge-sources.js";
import { runDocumentNormalizationCommand } from "./document-normalization-command.js";
import type { CliIo, CliServices } from "./types.js";
import { runKnowledgeInstruction } from "./knowledge-instruction-command.js";
import { runKnowledgeMaterializationRecovery } from "./knowledge-materialization-command.js";
import { runKnowledgeStructure } from "./knowledge-structure-command.js";
import { runKnowledgeDecisions } from "./knowledge-decisions-command.js";
import { runKnowledgeFreshness } from "./knowledge-freshness-command.js";
import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import {
  enclosingKnowledgeTransaction,
  foregroundKnowledgeMaterializationSettlement,
} from "./knowledge-materialization-wait.js";
import { runKnowledgeMigration } from "./knowledge-migration-command.js";
import { runKnowledgeDuties } from "./knowledge-duties-command.js";
import { runKnowledgeRuleViolations } from "./knowledge-rule-violations-command.js";
import {
  runKnowledgeRuleEnforcement,
  runKnowledgeRuleReport,
} from "./knowledge-rule-enforcement-command.js";
import { knowledgeUsage } from "./knowledge-usage.js";
import { runKnowledgeCanonicalization } from "./knowledge-canonicalization-command.js";
import { runKnowledgeRevert } from "./knowledge-revert-command.js";
import { runKnowledgeWeb } from "./knowledge-web-command.js";
import { GATE_WORK_UNTIL_MS, runKnowledgeGate } from "./knowledge-gate-command.js";
import {
  runKnowledgeAck,
  runKnowledgeRules,
  runKnowledgeSkills,
} from "./knowledge-store-command.js";
import { runKnowledgeRuleScopeDerive } from "./knowledge-rule-scope-derive-command.js";
import { runKnowledgeStoreMigration } from "./knowledge-store-migration-command.js";
import { lintKnowledgeAuthorityAgreement } from "@lervo/repository-knowledge-runtime";
import { runKnowledgeProposal } from "./knowledge-proposal-command.js";
import { runKnowledgeRuleAnswer } from "./written-answer-command.js";
import { runKnowledgeRuleBreaks } from "./written-breaks-command.js";
export { runKnowledgeMigration } from "./knowledge-migration-command.js";
export { formatKnowledgeMigrationPlan } from "./knowledge-migration-format.js";
export { knowledgeUsage } from "./knowledge-usage.js";

/**
 * The resident worker and convergence status own their marker handling, and migration settles
 * inside `runKnowledgeMigration`; every other subcommand waits for a live owner first.
 */
const SELF_SETTLING_SUBCOMMANDS = new Set([
  "worker",
  "convergence",
  "refresh",
  // ADR-0687 store reads and acknowledgements never wait on repository materialization.
  "rules",
  "skills",
  "ack",
  // ADR-0974: a trial's own state files.
  "duties",
  // A Git hook's two-second check never waits on materialization.
  "gate",
  // ADR-0687 migration and exchange read the base branch and the store, not materialization.
  "store",
  // ADR-0687 document proposals read the store and write only the agent's working tree.
  "proposal",
  // ADR-0930 comparisons are private state beside the repository, not materialized documents.
  "decisions",
]);

function knowledgeCommandRoot(args: string[], cwd: string): string {
  const index = args.indexOf("--root");
  const inline = args.find((arg) => arg.startsWith("--root="));
  return resolve(
    cwd,
    (index >= 0 ? args[index + 1] : undefined) ?? inline?.slice("--root=".length) ?? ".",
  );
}

export async function runKnowledgeCommand(
  args: string[],
  io: CliIo,
  services: Partial<
    Pick<
      CliServices,
      | "groundProductionRequest"
      | "crossCheckDurableInstruction"
      | "askKnowledgeRuleScope"
      | "crossCheckPlan"
      | "knowledgeMaterializationWait"
    >
  > & {
    /** "disabled" for a caller that shares its own scan and must leave the repository as it is. */
    lintPreparationCache?: LintPreparationCache;
  } = {},
): Promise<number> {
  const subcommand = args[0];
  let insideTransaction = false;
  if (subcommand !== undefined && !SELF_SETTLING_SUBCOMMANDS.has(subcommand)) {
    try {
      const settlement = foregroundKnowledgeMaterializationSettlement({
        repositoryRoot: knowledgeCommandRoot(args, io.cwd),
        io,
        timing: services.knowledgeMaterializationWait,
      });
      insideTransaction = (await settlement.settle()) === "enclosed";
    } catch (error) {
      writeCommandError(io, error, { json: args.includes("--json") });
      return 1;
    }
  }
  if (subcommand === "convergence") return runKnowledgeConvergenceCommand(args.slice(1), io);
  if (subcommand === "worker")
    return args.includes("--host")
      ? runHostKnowledgeResidentsCommand(args.slice(1), io)
      : runKnowledgeWorkerCommand(args.slice(1), io, {
          refreshHealth: prefetchResidentProjections,
        });
  if (subcommand === "refresh")
    return runKnowledgeMigration({ args: args.slice(1), io, mode: "refresh", services });
  if (subcommand === "canonicalization") return runKnowledgeCanonicalization(args.slice(1), io);
  if (subcommand === "normalize")
    return runDocumentNormalizationCommand(args.slice(1), io, services);
  if (subcommand === "materialize") return runKnowledgeMaterializationRecovery(args.slice(1), io);
  if (subcommand === "structure") return runKnowledgeStructure(args.slice(1), io, services);
  if (subcommand === "revert") return runKnowledgeRevert(args.slice(1), io);
  if (subcommand === "decisions") return runKnowledgeDecisions(args.slice(1), io);
  if (subcommand === "freshness") return runKnowledgeFreshness(args.slice(1), io);
  if (subcommand === "instruction") {
    return runKnowledgeInstruction(args.slice(1), io, services);
  }
  if (subcommand === "lint") {
    let json = false;
    try {
      const parsed = parseArgs({
        args: args.slice(1),
        strict: true,
        allowPositionals: false,
        options: { root: { type: "string" }, json: { type: "boolean" } },
      });
      json = parsed.values.json === true;
      const repositoryRoot = resolve(io.cwd, parsed.values.root ?? ".");
      const supplementalSources = await collectLocalKnowledgeSources(repositoryRoot);
      // The suite that verifies an effect reads the repository as that open transaction left it.
      const enclosing = insideTransaction ? enclosingKnowledgeTransaction() : null;
      const linted = await lintRepositoryKnowledge(repositoryRoot, {
        supplementalSources,
        // Only a settled repository's readings are kept for the next lint and query (ADR-1058).
        ...(enclosing === null
          ? { preparationCache: services.lintPreparationCache ?? "reuse" }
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
  if (subcommand === "query") return runKnowledgeQuery(args.slice(1), io);
  if (subcommand === "web") return runKnowledgeWeb(args.slice(1), io);
  if (subcommand === "rules" && args[1] === "derive")
    return runKnowledgeRuleScopeDerive(args.slice(2), io, services.askKnowledgeRuleScope);
  if (subcommand === "rules" && args[1] === "answer")
    return runKnowledgeRuleAnswer(args.slice(2), io);
  if (subcommand === "rules" && args[1] === "breaks")
    return runKnowledgeRuleBreaks(args.slice(2), io);
  if (subcommand === "rules" && args[1] === "violations")
    return runKnowledgeRuleViolations(args.slice(2), io);
  if (subcommand === "rules" && args[1] === "enforcement")
    return runKnowledgeRuleEnforcement(args.slice(2), io);
  if (subcommand === "rules" && args[1] === "report")
    return runKnowledgeRuleReport(args.slice(2), io);
  if (subcommand === "rules") return runKnowledgeRules(args.slice(1), io);
  if (subcommand === "skills") return runKnowledgeSkills(args.slice(1), io);
  if (subcommand === "duties") return runKnowledgeDuties(args.slice(1), io);
  if (subcommand === "ack") return runKnowledgeAck(args.slice(1), io);
  if (subcommand === "gate")
    return runKnowledgeGate(args.slice(1), io, process.env, new Date(), GATE_WORK_UNTIL_MS);
  if (subcommand === "store") return runKnowledgeStoreMigration(args.slice(1), io);
  if (subcommand === "proposal") return runKnowledgeProposal(args.slice(1), io);
  writeCommandError(io, new CommandUsageError("Specify a supported knowledge subcommand."), {
    usage: knowledgeUsage,
  });
  return 1;
}
