import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { createTerminalCoverageReport } from "@lervo/diagnostics";
import {
  openProjectStorage,
  openReadOnlyKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
  type ProjectStorage,
} from "@lervo/project-storage";
import { RepositoryKnowledgeError } from "@lervo/repository-knowledge";
import { readTerminalSkillUsage, scanTurnRuleUse } from "@lervo/repository-knowledge-runtime";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { foregroundKnowledgeMaterializationSettlement } from "./knowledge-materialization-wait.js";
import { formatTerminalCoverageReport } from "./terminal-coverage-format.js";
import { runTerminalBudgetCommand } from "./terminal-budget-command.js";
import { terminalUsage } from "./terminal-command-usage.js";
import { runTerminalDeclareCommand } from "./terminal-declaration-command.js";
import { runTerminalCheckpointCommand } from "./terminal-checkpoint-command.js";
import { runTerminalHookCommand } from "./terminal-hook-command.js";
import { runTerminalHookTimesCommand } from "./terminal-hook-times-command.js";
import { knowledgeObservable } from "./terminal-knowledge-reading.js";
import { inspectTerminalLifecycle } from "./terminal-lifecycle-inspection.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { resolveTerminalRepositoryRoot } from "./terminal-repository-root.js";
import type { CliIo, CliServices } from "./types.js";

export { terminalUsage } from "./terminal-command-usage.js";
async function runCoverage(args: string[], io: CliIo): Promise<number> {
  let storage: ProjectStorage | undefined;
  let knowledge: KnowledgeStoreStorage | null = null;
  try {
    const parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        root: { type: "string" },
        provider: { type: "string" },
        limit: { type: "string" },
        json: { type: "boolean" },
      },
    });
    if (
      parsed.values.provider !== undefined &&
      parsed.values.provider !== "codex" &&
      parsed.values.provider !== "claude"
    )
      throw new CommandUsageError("--provider must be codex or claude.");
    const limit = parsed.values.limit === undefined ? 20 : Number(parsed.values.limit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new CommandUsageError("--limit must be an integer between 1 and 100.");
    // A linked worktree's turns are recorded in its registered repository (ADR-0633).
    const root = (
      await resolveCommandRoots(
        await resolveTerminalRepositoryRoot(resolve(io.cwd, parsed.values.root ?? ".")),
      )
    ).evidenceRoot;
    storage = await openProjectStorage(root);
    // A store that does not open still leaves the rest of the report; its turns say so by code.
    const rules = await openReadOnlyKnowledgeStoreStorage(root).catch((error: unknown) => {
      const { code, message } = error as NodeJS.ErrnoException;
      io.stderr(`knowledge_store_unreadable: ${code ?? "unknown"}: ${message}\n`);
      return null;
    });
    knowledge = rules;
    const report = createTerminalCoverageReport({
      projectId: storage.manifest.projectId,
      events: storage.events,
      ...(parsed.values.provider === undefined ? {} : { provider: parsed.values.provider }),
      limit,
      ruleUse: (windows) =>
        rules === null ? null : scanTurnRuleUse(rules, windows, knowledgeObservable),
    });
    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      io.stdout(formatTerminalCoverageReport(report));
    }
    return 0;
  } catch (error) {
    writeCommandError(io, error, { usage: terminalUsage });
    return 1;
  } finally {
    await knowledge?.close().catch(() => undefined);
    await storage?.close();
  }
}

export async function runTerminalCommand(
  args: string[],
  io: CliIo,
  services: Pick<CliServices, "createTerminalStageObservation">,
): Promise<number> {
  if (args[0] === "hook") return runTerminalHookCommand(args.slice(1), io, services);
  if (args[0] === "declare") return runTerminalDeclareCommand(args.slice(1), io);
  if (args[0] === "checkpoint") return runTerminalCheckpointCommand(args.slice(1), io);
  if (args[0] === "coverage") return runCoverage(args.slice(1), io);
  if (args[0] === "budget") return runTerminalBudgetCommand(args.slice(1), io);
  if (args[0] === "hook-times") return runTerminalHookTimesCommand(args.slice(1), io);
  if (args[0] === "status") {
    let parsed;
    try {
      parsed = parseArgs({
        args: args.slice(1),
        strict: true,
        allowPositionals: false,
        options: { root: { type: "string" }, json: { type: "boolean" } },
      });
    } catch (error) {
      writeCommandError(io, error, { usage: terminalUsage });
      return 1;
    }
    try {
      // The repository's evidence, and this checkout's files and workstream (ADR-0633).
      const roots = await resolveCommandRoots(
        await resolveTerminalRepositoryRoot(resolve(io.cwd, parsed.values.root ?? ".")),
      );
      const root = roots.evidenceRoot;
      const result = await inspectTerminalLifecycle(
        root,
        undefined,
        foregroundKnowledgeMaterializationSettlement({ repositoryRoot: root, io }),
        roots.executionRoot,
      );
      const skillUsage = await readTerminalSkillUsage(root);
      io.stdout(
        parsed.values.json
          ? `${JSON.stringify({ ...result, skillUsage }, null, 2)}\n`
          : [
              `Lervo terminal lifecycle: ${result.status}`,
              `Hook endpoint observation: ${result.runtimeActivation.status} (does not prove provider authorship)`,
              `Activation readiness: ${result.activationReadiness.status}`,
              `Native skill usage: ${skillUsage === null ? "unavailable" : `${skillUsage.observedTurnCount} observed turns; ${skillUsage.skills.filter((skill) => skill.retirementCandidate).length} retirement candidates for principal proxy review`}`,
              ...result.issues.map(
                (item) =>
                  `  ${item.code}: ${item.detail === undefined ? "" : `${item.detail}; `}${item.command}`,
              ),
              ...result.activationReadiness.actions.map(
                (item) => `  ${item.provider} [${item.code}]: ${item.instruction}`,
              ),
              "",
            ].join("\n"),
      );
      return result.status === "current" && result.activationReadiness.status === "ready" ? 0 : 1;
    } catch (error) {
      io.stderr(
        error instanceof RepositoryKnowledgeError
          ? `${error.publicDiagnostic?.code ?? error.code}: Terminal lifecycle inspection failed.${
              error.publicDiagnostic === undefined ? "" : ` ${error.publicDiagnostic.message}`
            }\n`
          : "terminal_lifecycle_inspection_failed: Terminal lifecycle inspection failed. Run lervo migrate knowledge, then lervo knowledge lint, and retry status.\n",
      );
      return 1;
    }
  }
  writeCommandError(io, new CommandUsageError("Specify a supported terminal subcommand."), {
    usage: terminalUsage,
  });
  return 1;
}
