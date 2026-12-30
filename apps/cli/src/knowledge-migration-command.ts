import { ensureHostTerminalRuntime } from "./terminal-runtime.js";
import { rememberTerminalWorkerEntry } from "./terminal-worker-entry.js";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { lstat } from "node:fs/promises";
import {
  applyKnowledgeMigrationPlan,
  createKnowledgeInstructionBridgePlan,
  type RepositoryKnowledgeScan,
  type RepositoryLayoutMigrationPlan,
  createKnowledgeMigrationPlan,
  lintRepositoryKnowledge,
  inspectConfiguredDocumentNormalization,
  scanConfiguredRepositoryKnowledge,
  serializableTerminalIntegrationPlan,
  type KnowledgeMaterializationReceipt,
} from "@lervo/repository-knowledge";
import { openProjectStorage } from "@lervo/project-storage";
import { applyGeneratedEffect, generatedEffectLine } from "./generated-effect.js";
import { assertNoOwnerHold } from "./working-tree-effect.js";
import { planKnowledgeMigrationRouting } from "./knowledge-migration-routing.js";
import { migrationDeferralOutput } from "./knowledge-migration-deferrals.js";
import { collectLocalKnowledgeSources } from "./knowledge-sources.js";
import { foregroundKnowledgeMaterializationSettlement } from "./knowledge-materialization-wait.js";
import { runDocumentNormalizationCommand } from "./document-normalization-command.js";
import {
  applyTerminalIntegrationStage,
  planTerminalIntegrationStage,
} from "./terminal-integration-stage.js";
import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import { runInstructionBootstrapStage } from "./instruction-bootstrap-command.js";
import type { CliIo, CliServices } from "./types.js";
import { runInstructionBridge } from "./instruction-bridge-command.js";
import { migrateUsage } from "./knowledge-migration-usage.js";
import { knowledgeUsage } from "./knowledge-usage.js";
import { recordStructuralMaterialization } from "./structural-materialization-event.js";
import {
  formatKnowledgeMigrationBlockers,
  formatKnowledgeMigrationPlan,
  printableKnowledgeMigrationPlan,
} from "./knowledge-migration-format.js";
import { runRepositoryLayoutStage } from "./repository-layout-stage.js";
import { runContinuationWorkstreamStage } from "./continuation-workstream-stage.js";
import { runDocumentSizeSplitStage } from "./document-size-split-stage.js";
import { normalizationProviderSelection } from "./normalization-provider-selection.js";
import { crossCheckPlan } from "./plan-cross-check.js";
import { REMOVED_APPROVE_ITEM, REMOVED_LAYOUT_DECISION } from "./removed-approval-options.js";
import {
  formatTerminalIntegrationPlan,
  terminalIntegrationAppliedOutput,
} from "./terminal-integration-format.js";
import {
  expectedInstructionBridgeTransitions,
  structuralKnowledgeLintCodes,
  validateKnowledgeStage,
} from "./knowledge-stage-lint.js";

/** Refuses to apply a terminal integration plan that is blocked or is not the one asked for. */
function assertTerminalPlanApplies(
  terminal: Awaited<ReturnType<typeof planTerminalIntegrationStage>>["plan"],
  requestedPlanId: string,
): void {
  if (terminal.status === "blocked")
    throw new CommandFailure(
      "terminal_integration_plan_blocked",
      "The terminal integration plan is blocked; provider configuration must be repaired before apply.",
    );
  if (requestedPlanId !== terminal.planId)
    throw new CommandFailure(
      "terminal_integration_plan_changed",
      "The requested plan ID does not match the current terminal integration plan.",
    );
}

/** What an applied materialization reports, its undo included, as text or JSON. */
function materializedOutput(
  applied: Awaited<ReturnType<typeof applyGeneratedEffect<KnowledgeMaterializationReceipt>>>,
  json: boolean,
): string {
  const { receipt, effect, undo } = applied;
  return json
    ? `${JSON.stringify({ ...receipt, notice: { effect, undo } }, null, 2)}\n`
    : `Repository knowledge materialized. Created ${receipt.created.length}, updated ${receipt.updated.length}, unchanged ${receipt.unchanged.length}\nsource snapshot: ${receipt.sourceSnapshotId}\n${generatedEffectLine(applied)}\n`;
}

/** The options of one line; an option that was removed is refused with what replaced it. */
function migrationOptions(args: string[]) {
  if (args.some((arg) => /^--(?:accept|decline)-layout(?:=|$)/u.test(arg)))
    throw new CommandUsageError(REMOVED_LAYOUT_DECISION);
  if (args.some((arg) => /^--approve-item(?:=|$)/u.test(arg)))
    throw new CommandUsageError(REMOVED_APPROVE_ITEM);
  return parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      root: { type: "string" },
      apply: { type: "string" },
      "continuation-source": { type: "string" },
      provider: { type: "string" },
      candidate: { type: "string" },
      model: { type: "string" },
      executable: { type: "string" },
      "timeout-ms": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      rebuild: { type: "boolean" },
      "integration-head": { type: "boolean" },
    },
  }).values;
}

export async function runKnowledgeMigration(input: {
  args: string[];
  io: CliIo;
  mode: "migrate" | "refresh";
  /** Receives the layout plan this run evaluated, so a caller need not plan it again. */
  observeLayout?: (layout: RepositoryLayoutMigrationPlan) => void;
  services?: Partial<Pick<CliServices, "crossCheckPlan">>;
}): Promise<number> {
  let io = input.io;
  const crossCheck = input.services?.crossCheckPlan ?? crossCheckPlan;
  const usage = input.mode === "migrate" ? migrateUsage : knowledgeUsage;
  let values: ReturnType<typeof migrationOptions>;
  try {
    values = migrationOptions(input.args);
  } catch (error) {
    writeCommandError(io, error, { json: input.args.includes("--json"), usage });
    return 1;
  }
  if (values.help) {
    io.stdout(`${usage}\n`);
    return 0;
  }
  try {
    const repositoryRoot = resolve(io.cwd, values.root ?? ".");
    if (
      values.provider !== undefined &&
      values.provider !== "codex" &&
      values.provider !== "claude"
    )
      throw new CommandUsageError("--provider must be codex or claude.");
    const provider = values.provider as "codex" | "claude" | undefined;
    if (input.mode === "migrate") {
      await ensureHostTerminalRuntime();
      await rememberTerminalWorkerEntry(repositoryRoot, process.env.LERVO_CLI_ENTRY);
    }
    if (values.rebuild === true && input.mode !== "refresh")
      throw new CommandUsageError("--rebuild is supported only by lervo knowledge refresh.");
    await foregroundKnowledgeMaterializationSettlement({ repositoryRoot, io }).settle();
    const supplementalSources = await collectLocalKnowledgeSources(repositoryRoot);
    // ADR-0578: the stage plans before the first write read one scan. Every apply recreates its
    // plan from a fresh scan and refuses a different plan ID, so the shared scan cannot go stale.
    // An apply releases it first, so it never doubles the apply's peak memory.
    let preparedScan: RepositoryKnowledgeScan | undefined = (
      await scanConfiguredRepositoryKnowledge(repositoryRoot, { supplementalSources })
    ).scan;
    const stage = {
      repositoryRoot,
      supplementalSources,
      ...(values.apply === undefined ? {} : { applyPlanId: values.apply }),
      ...(provider === undefined ? {} : { provider }),
      json: values.json ?? false,
      io,
      crossCheckPlan: crossCheck,
    };
    const continuation =
      input.mode === "migrate"
        ? await runContinuationWorkstreamStage({
            ...stage,
            preparedScan,
            ...(values["continuation-source"] === undefined
              ? {}
              : { sourcePath: values["continuation-source"] }),
          })
        : null;
    if (continuation !== null) return continuation;
    const bootstrap = await runInstructionBootstrapStage({ ...stage, preparedScan });
    if (bootstrap !== null) return bootstrap;
    // The generated canonical AGENTS.md entrypoint is materialized by the base
    // knowledge stage. Defer agent-surface routing until that source exists so
    // a fresh repository containing portable skills can bootstrap safely.
    let hasCanonicalAgentInstructions = false;
    try {
      const agentsPath = resolve(repositoryRoot, "AGENTS.md");
      hasCanonicalAgentInstructions = (await lstat(agentsPath)).isFile();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const agentSurfaceWithoutCanonical =
      !hasCanonicalAgentInstructions &&
      (
        await Promise.all(
          [".agents/skills", ".claude/rules", "docs/instructions"].map(async (path) => {
            try {
              return (await lstat(resolve(repositoryRoot, path))).isDirectory();
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
              throw error;
            }
          }),
        )
      ).some(Boolean);
    const layout =
      input.mode === "migrate" && !agentSurfaceWithoutCanonical
        ? await planKnowledgeMigrationRouting({
            repositoryRoot,
            supplementalSources,
            preparedScan,
            classify: values.apply === undefined,
            ...(values.provider === undefined ? {} : { provider: values.provider }),
            ...(values.model === undefined ? {} : { model: values.model }),
            ...(values.executable === undefined ? {} : { executable: values.executable }),
            ...(values["timeout-ms"] === undefined ? {} : { timeoutMs: values["timeout-ms"] }),
          })
        : null;
    if (layout !== null) input.observeLayout?.(layout);
    if (layout !== null && layout.status !== "current") {
      if (values.apply !== undefined) preparedScan = undefined;
      return await runRepositoryLayoutStage({ ...stage, layout });
    }
    io = migrationDeferralOutput(io, layout, values.json ?? false);
    const plan = await createKnowledgeMigrationPlan({
      repositoryRoot,
      mode: input.mode,
      repairMode: values.rebuild === true ? "replace_unrecorded_structural_records" : "none",
      reconciliationMode:
        values["integration-head"] === true ? "integration_head_incremental" : "full",
      supplementalSources,
      preparedScan,
      documentFacts: undefined,
    });
    const structuralCurrent = plan.operations.every(
      (operation) => operation.action === "unchanged",
    );
    if (input.mode === "migrate" && structuralCurrent) {
      const bridge = await createKnowledgeInstructionBridgePlan({
        repositoryRoot,
        provider: "claude",
        supplementalSources,
        preparedScan,
        documentFacts: undefined,
      });
      if (bridge.status !== "current") return await runInstructionBridge(stage);
    }
    if (input.mode === "migrate" && structuralCurrent) {
      const prepared = await planTerminalIntegrationStage(repositoryRoot);
      const terminal = prepared.plan;
      if (terminal.status !== "current") {
        if (values.apply === undefined) {
          io.stdout(
            values.json
              ? `${JSON.stringify(serializableTerminalIntegrationPlan(terminal), null, 2)}\n`
              : formatTerminalIntegrationPlan(terminal),
          );
          return terminal.status === "blocked" ? 1 : 0;
        }
        assertTerminalPlanApplies(terminal, values.apply);
        await assertNoOwnerHold(repositoryRoot, terminal.planId);
        const applied = await applyTerminalIntegrationStage({
          repositoryRoot,
          prepared,
          now: new Date(),
        });
        io.stdout(terminalIntegrationAppliedOutput(applied, repositoryRoot, values.json === true));
        return 0;
      }
    }
    if (input.mode === "migrate" && structuralCurrent) {
      const sizeSplit = await runDocumentSizeSplitStage({ ...stage, preparedScan }); // ADR-0653
      if (sizeSplit !== null) return sizeSplit;
      if (
        values.provider !== undefined &&
        values.candidate === undefined &&
        layout?.deferredDocuments.some((document) => document.resolution === "provider_unavailable")
      ) {
        io.stdout(
          values.json
            ? `${JSON.stringify(printableKnowledgeMigrationPlan(plan), null, 2)}\n`
            : formatKnowledgeMigrationPlan(plan),
        );
        return plan.status === "ready" ? 0 : 1;
      }
      if (values.provider !== undefined || values.candidate !== undefined) {
        return runDocumentNormalizationCommand(
          [
            ...(values.provider === undefined ? [] : ["--provider", values.provider]),
            ...(values.candidate === undefined ? [] : ["--candidate", values.candidate]),
            "--root",
            repositoryRoot,
            ...(values.model === undefined ? [] : ["--model", values.model]),
            ...(values.executable === undefined ? [] : ["--executable", values.executable]),
            ...(values["timeout-ms"] === undefined ? [] : ["--timeout-ms", values["timeout-ms"]]),
            ...(values.apply === undefined ? [] : ["--apply", values.apply]),
            ...(values.json ? ["--json"] : []),
          ],
          io,
          { crossCheckPlan: crossCheck },
        );
      }
      if (values.apply === undefined) {
        const normalization = await inspectConfiguredDocumentNormalization({
          repositoryRoot,
          supplementalSources,
          preparedScan,
        });
        if (normalization.pendingDocuments.length > 0) {
          io.stdout(normalizationProviderSelection(repositoryRoot, normalization, values.json));
          return 0;
        }
      }
    }
    if (values.apply === undefined) {
      io.stdout(
        values.json
          ? `${JSON.stringify(printableKnowledgeMigrationPlan(plan), null, 2)}\n`
          : formatKnowledgeMigrationPlan(plan),
      );
      return plan.status === "ready" ? 0 : 1;
    }
    if (values.apply !== plan.planId)
      throw new CommandFailure(
        "knowledge_plan_stale",
        "The requested plan ID does not match the current read-only plan. A source or target may have changed; review the plan again.",
      );
    if (plan.status === "blocked")
      throw new CommandFailure(
        "knowledge_plan_blocked",
        `The repository knowledge ${plan.mode} plan is blocked and was not applied.\n${formatKnowledgeMigrationBlockers(plan).join("\n")}`,
        {
          planId: plan.planId,
          blockers: plan.blockers,
          conflicts: plan.operations
            .filter((operation) => operation.action === "conflict")
            .map(({ path, reason }) => ({ path, reason })),
        },
      );
    preparedScan = undefined;
    const baselineValidation = await lintRepositoryKnowledge(plan.repositoryRoot, {
      supplementalSources,
    });
    const storage = await openProjectStorage(plan.repositoryRoot);
    let applied;
    try {
      // ADR-0708: generated knowledge outputs stay in the working tree for whoever ran the command.
      applied = await applyGeneratedEffect({
        repositoryRoot: plan.repositoryRoot,
        plan,
        notice: {
          effect: "knowledge_migration",
          planId: plan.planId,
          reason: "refreshed the generated repository knowledge outputs",
        },
        apply: (onWritesKept) =>
          applyKnowledgeMigrationPlan(
            plan,
            new Date(),
            async (applied) => {
              const observedValidation = await lintRepositoryKnowledge(plan.repositoryRoot, {
                supplementalSources,
              });
              const validation = validateKnowledgeStage({
                stage: "structural materialization",
                before: baselineValidation,
                after: observedValidation,
                ownedErrorCodes: structuralKnowledgeLintCodes,
                expectedTransitionCodes: expectedInstructionBridgeTransitions(plan.operations),
              });
              await recordStructuralMaterialization({ storage, plan, applied, validation });
            },
            { supplementalSources, onWritesKept },
          ),
      });
    } finally {
      await storage.close();
    }
    io.stdout(materializedOutput(applied, values.json === true));
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json: values.json === true });
    return 1;
  }
}
