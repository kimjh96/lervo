import { resolve } from "node:path";

import type { LintPreparationCache } from "@lervo/repository-knowledge";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import type { LintEvidence } from "./knowledge-lint-command.js";
import { JUDGMENT_WORKER_FLAG } from "./resident-judgment-worker.js";
import { PROJECTION_WORKER_FLAG } from "./resident-projection-worker.js";
import type { CliIo, CliServices } from "./types.js";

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
  // ADR-1108: private state beside the repository, and the link web.
  "unlinked",
]);

function knowledgeCommandRoot(args: string[], cwd: string): string {
  const index = args.indexOf("--root");
  const inline = args.find((arg) => arg.startsWith("--root="));
  return resolve(
    cwd,
    (index >= 0 ? args[index + 1] : undefined) ?? inline?.slice("--root=".length) ?? ".",
  );
}

/** `lervo knowledge rules` and the actions under it. */
async function runKnowledgeRulesFamily(
  args: string[],
  io: CliIo,
  ask: CliServices["askKnowledgeRuleScope"] | undefined,
): Promise<number> {
  if (args[0] === "derive")
    return (await import("./knowledge-rule-scope-derive-command.js")).runKnowledgeRuleScopeDerive(
      args.slice(1),
      io,
      ask,
    );
  if (args[0] === "answer")
    return (await import("./written-answer-command.js")).runKnowledgeRuleAnswer(args.slice(1), io);
  if (args[0] === "breaks")
    return (await import("./written-breaks-command.js")).runKnowledgeRuleBreaks(args.slice(1), io);
  if (args[0] === "violations")
    return (await import("./knowledge-rule-violations-command.js")).runKnowledgeRuleViolations(
      args.slice(1),
      io,
    );
  if (args[0] === "enforcement")
    return (await import("./knowledge-rule-enforcement-command.js")).runKnowledgeRuleEnforcement(
      args.slice(1),
      io,
    );
  if (args[0] === "report")
    return (await import("./knowledge-rule-enforcement-command.js")).runKnowledgeRuleReport(
      args.slice(1),
      io,
    );
  return (await import("./knowledge-store-command.js")).runKnowledgeRules(args, io);
}

/** `lervo knowledge worker`: a resident, one of the processes a resident starts, or one cycle. */
async function runKnowledgeWorkerSubcommand(args: readonly string[], io: CliIo): Promise<number> {
  if (args.includes(PROJECTION_WORKER_FLAG))
    return (await import("./resident-projection-command.js")).runResidentProjectionWorker(io);
  if (args.includes(JUDGMENT_WORKER_FLAG))
    return (await import("./resident-judgment-command.js")).runResidentJudgmentWorker(io);
  if (args.includes("--host"))
    return (await import("./knowledge-host-resident-command.js")).runHostKnowledgeResidentsCommand(
      args,
      io,
    );
  return (await import("./knowledge-worker-command.js")).runKnowledgeWorkerCommand(args, io, {
    startProjections: (await import("./resident-projection-process.js")).residentProjectionProcess,
    startJudgments: (await import("./resident-judgment-process.js")).residentJudgmentProcess,
  });
}

/** Runs one `lervo knowledge` subcommand, loading that subcommand's code alone (ADR-1102). */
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
    /** "in_the_scan" for a caller whose plan scanned the evidence, so that both take one scan. */
    lintEvidence?: LintEvidence;
  } = {},
): Promise<number> {
  const subcommand = args[0];
  let insideTransaction = false;
  if (subcommand !== undefined && !SELF_SETTLING_SUBCOMMANDS.has(subcommand)) {
    try {
      const { foregroundKnowledgeMaterializationSettlement } =
        await import("./knowledge-materialization-wait.js");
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
  if (subcommand === "convergence")
    return (await import("./knowledge-convergence-command.js")).runKnowledgeConvergenceCommand(
      args.slice(1),
      io,
    );
  if (subcommand === "worker") return runKnowledgeWorkerSubcommand(args.slice(1), io);
  if (subcommand === "refresh")
    return (await import("./knowledge-migration-command.js")).runKnowledgeMigration({
      args: args.slice(1),
      io,
      mode: "refresh",
      services,
    });
  if (subcommand === "canonicalization")
    return (await import("./knowledge-canonicalization-command.js")).runKnowledgeCanonicalization(
      args.slice(1),
      io,
    );
  if (subcommand === "normalize")
    return (await import("./document-normalization-command.js")).runDocumentNormalizationCommand(
      args.slice(1),
      io,
      services,
    );
  if (subcommand === "materialize")
    return (
      await import("./knowledge-materialization-command.js")
    ).runKnowledgeMaterializationRecovery(args.slice(1), io);
  if (subcommand === "structure")
    return (await import("./knowledge-structure-command.js")).runKnowledgeStructure(
      args.slice(1),
      io,
      services,
    );
  if (subcommand === "revert")
    return (await import("./knowledge-revert-command.js")).runKnowledgeRevert(args.slice(1), io);
  if (subcommand === "unlinked")
    return (await import("./knowledge-unlinked-command.js")).runKnowledgeUnlinked(
      args.slice(1),
      io,
    );
  if (subcommand === "decisions")
    return (await import("./knowledge-decisions-command.js")).runKnowledgeDecisions(
      args.slice(1),
      io,
    );
  if (subcommand === "freshness")
    return (await import("./knowledge-freshness-command.js")).runKnowledgeFreshness(
      args.slice(1),
      io,
    );
  if (subcommand === "instruction") {
    return (await import("./knowledge-instruction-command.js")).runKnowledgeInstruction(
      args.slice(1),
      io,
      services,
    );
  }
  if (subcommand === "lint")
    return (await import("./knowledge-lint-command.js")).runKnowledgeLint(args.slice(1), io, {
      insideTransaction,
      preparationCache: services.lintPreparationCache,
      evidence: services.lintEvidence,
    });
  if (subcommand === "query")
    return (await import("./knowledge-query-command.js")).runKnowledgeQuery(args.slice(1), io);
  if (subcommand === "web")
    return (await import("./knowledge-web-command.js")).runKnowledgeWeb(args.slice(1), io);
  if (subcommand === "rules")
    return runKnowledgeRulesFamily(args.slice(1), io, services.askKnowledgeRuleScope);
  if (subcommand === "skills")
    return (await import("./knowledge-store-command.js")).runKnowledgeSkills(args.slice(1), io);
  if (subcommand === "duties")
    return (await import("./knowledge-duties-command.js")).runKnowledgeDuties(args.slice(1), io);
  if (subcommand === "ack")
    return (await import("./knowledge-store-command.js")).runKnowledgeAck(args.slice(1), io);
  if (subcommand === "gate") {
    const gate = await import("./knowledge-gate-command.js");
    return gate.runKnowledgeGate(
      args.slice(1),
      io,
      process.env,
      new Date(),
      gate.GATE_WORK_UNTIL_MS,
    );
  }
  if (subcommand === "store")
    return (await import("./knowledge-store-migration-command.js")).runKnowledgeStoreMigration(
      args.slice(1),
      io,
    );
  if (subcommand === "proposal")
    return (await import("./knowledge-proposal-command.js")).runKnowledgeProposal(
      args.slice(1),
      io,
    );
  const { knowledgeUsage } = await import("./knowledge-usage.js");
  writeCommandError(io, new CommandUsageError("Specify a supported knowledge subcommand."), {
    usage: knowledgeUsage,
  });
  return 1;
}
