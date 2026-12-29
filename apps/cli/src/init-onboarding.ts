import { applyCapabilityMigration, createCapabilityMigrationPlan } from "@lervo/capabilities";

import { heldKnowledgeEffectReason, holdEffect } from "./held-effect-debt.js";
import { knowledgeBackgroundOwner } from "./knowledge-background-owner.js";
import { runKnowledgeMigration } from "./knowledge-migration-command.js";

export interface OnboardingResult {
  /**
   * `background_owned`: ADR-0469 continuity owns the remaining normalization debt. `lervo_debt`
   * (ADR-0561): a stage Lervo could not plan or apply yet, with the code that says why in
   * `debtReason`. `lervo upgrade --apply` retries it, unless the reason is the owner's own hold.
   */
  status: "lervo_debt" | "provider_ready" | "background_owned" | "blocked";
  completedStages: string[];
  pendingStage: string | null;
  pendingPlan: Record<string, unknown> | null;
  debtReason?: string;
}

/** The error code a failed `--json` knowledge command reports, if any. */
function commandErrorCode(output: string[]): string | null {
  try {
    const value = JSON.parse(output.join("")) as { error?: { code?: unknown } };
    return typeof value.error?.code === "string" ? value.error.code : null;
  } catch {
    return null;
  }
}

/**
 * `lervo init --onboard`: packages repository skills and applies the knowledge stages in order. It
 * hires no agent (ADR-0709): no stage needs one, and the project's first conversation proposes a
 * Product Owner (ADR-0646). A reviewed plan is cross-checked by `--apply`; a stage Lervo cannot
 * apply yet is Lervo debt (ADR-0561), never an owner decision.
 */
export async function bootstrapOnboarding(root: string): Promise<OnboardingResult> {
  const completedStages = ["project_identity"];
  const capabilityPlan = await createCapabilityMigrationPlan(root);
  if (capabilityPlan.status === "ready") await applyCapabilityMigration(capabilityPlan);
  completedStages.push("capability_repository_migration");
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await runKnowledgeMigration({
      args: ["--root", root, "--json"],
      io: {
        cwd: root,
        stdout: (message) => stdout.push(message),
        stderr: (message) => stderr.push(message),
      },
      mode: "migrate",
    });
    let plan: Record<string, unknown>;
    try {
      plan = JSON.parse(stdout.join("")) as Record<string, unknown>;
    } catch {
      return {
        status: "blocked",
        completedStages,
        pendingStage: "knowledge",
        pendingPlan: {
          failure: stderr.join("").trim() || "knowledge_plan_unavailable",
          exitCode: code,
        },
      };
    }
    // The command failed before it had a plan: its own code says why, and no stage is known.
    const planFailure = plan.status === "failed" ? commandErrorCode(stdout) : null;
    if (planFailure !== null)
      return {
        status: "lervo_debt",
        completedStages,
        pendingStage: "knowledge",
        pendingPlan: plan,
        debtReason: planFailure,
      };
    // ADR-0561: a reviewed plan applies like a ready one; `--apply` cross-checks it first in a fresh
    // no-capability session, and a disagreement or a missing reviewer holds it as Lervo debt.
    if (
      (plan.status === "ready" || plan.status === "review_required") &&
      typeof plan.planId === "string"
    ) {
      const applyOutput: string[] = [];
      const applyError: string[] = [];
      const applied = await runKnowledgeMigration({
        args: ["--root", root, "--apply", plan.planId, "--json"],
        io: {
          cwd: root,
          stdout: (message) => applyOutput.push(message),
          stderr: (message) => applyError.push(message),
        },
        mode: "migrate",
      });
      // ADR-0561: a refused cross-check, or the owner's hold.
      const reasonCode = heldKnowledgeEffectReason(
        applied === 0 ? null : commandErrorCode(applyOutput),
      );
      if (reasonCode !== null) {
        await holdEffect({
          repositoryRoot: root,
          effect: "upgrade_knowledge",
          subject: plan.planId,
          reasonCode,
        });
        return {
          status: "lervo_debt",
          completedStages,
          pendingStage: String(plan.planKind ?? "knowledge"),
          pendingPlan: { planId: plan.planId },
          debtReason: reasonCode,
        };
      }
      if (applied !== 0)
        return {
          status: "blocked",
          completedStages,
          pendingStage: "knowledge",
          pendingPlan: { failure: applyError.join("").trim() || "safe_stage_apply_failed" },
        };
      completedStages.push(String(plan.planKind ?? "knowledge_materialization"));
      continue;
    }
    if (plan.status === "current") {
      completedStages.push(String(plan.planKind ?? "knowledge"));
      return {
        status: "provider_ready",
        completedStages,
        pendingStage: null,
        pendingPlan: null,
      };
    }
    // ADR-0469: with a delegation or host continuity policy, the resident owns provider selection.
    if (plan.status === "provider_required" && (await knowledgeBackgroundOwner(root)) !== null)
      return {
        status: "background_owned",
        completedStages: [...completedStages, "knowledge_continuity"],
        pendingStage: null,
        pendingPlan: null,
      };
    const pendingStage = String(
      plan.planKind ??
        (plan.status === "provider_required" ? "document_normalization" : "provider_integration"),
    );
    // A provider-required stage waits for a provider or delegation Lervo admits itself.
    return {
      status: plan.status === "blocked" ? "blocked" : "lervo_debt",
      completedStages,
      pendingStage,
      pendingPlan: plan,
      ...(plan.status === "blocked"
        ? {}
        : {
            debtReason:
              plan.status === "provider_required"
                ? "normalization_awaits_background_owner"
                : String(plan.status),
          }),
    };
  }
  return {
    status: "blocked",
    completedStages,
    pendingStage: "onboarding_iteration_limit",
    pendingPlan: null,
  };
}
