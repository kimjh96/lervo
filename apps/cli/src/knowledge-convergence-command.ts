import { loadProjectManifest, resolveProjectPaths } from "@lervo/project";
import { openReadOnlyProjectStorage } from "@lervo/project-storage";
import {
  inspectAutonomousKnowledgeStatus,
  maintenanceStepsStatus,
  readAutonomousKnowledgeStatus,
} from "@lervo/repository-knowledge-runtime";
import { CommandUsageError, withheldFailure, writeCommandError } from "./command-error-output.js";
import type { CliIo } from "./types.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { readKnowledgeCycleSlot } from "./knowledge-cycle-slot.js";
import { runKnowledgeConvergenceDelegationCommand } from "./knowledge-convergence-delegation-command.js";
import { runKnowledgeConvergenceOwnerCommand } from "./knowledge-convergence-owner-command.js";
import { runKnowledgeConvergenceDoctorCommand } from "./knowledge-convergence-doctor-command.js";
import { runKnowledgeProviderProbeCommand } from "./knowledge-provider-probe-command.js";
import { KNOWLEDGE_BACKGROUND_TEXT } from "./knowledge-background-text.js";

const usage =
  "Usage: lervo knowledge convergence <status|inspect|doctor|owner|delegation|provider-probe> [--json]";

/** Baseline migration rehearsal and status are read-only and grant no semantic approval. */
export async function runKnowledgeConvergenceCommand(
  args: readonly string[],
  io: CliIo,
): Promise<number> {
  if (args[0] === "provider-probe") return runKnowledgeProviderProbeCommand(args.slice(1), io);
  if (args[0] === "delegation") return runKnowledgeConvergenceDelegationCommand(args.slice(1), io);
  if (args[0] === "owner") return runKnowledgeConvergenceOwnerCommand(args.slice(1), io);
  if (args[0] === "doctor") return runKnowledgeConvergenceDoctorCommand(args.slice(1), io);
  if (
    !["status", "inspect"].includes(args[0] ?? "") ||
    args.slice(1).some((arg) => arg !== "--json")
  ) {
    writeCommandError(io, new CommandUsageError(KNOWLEDGE_BACKGROUND_TEXT.wrongLine), {
      json: args.includes("--json"),
      usage,
    });
    return 1;
  }
  try {
    // ADR-0675: a linked worktree, such as an ADE workspace, reads its repository's resident.
    const { evidenceRoot } = await resolveCommandRoots(io.cwd);
    if (args[0] === "status") {
      const paths = resolveProjectPaths(evidenceRoot);
      const manifest = await loadProjectManifest(paths.repositoryRoot);
      const status = {
        ...(await readAutonomousKnowledgeStatus({ paths, manifest })),
        // When each step of its turns last ran, and which wait for a turn that reaches them.
        maintenanceSteps: await maintenanceStepsStatus(paths.repositoryRoot),
        // ADR-0960: this repository may be waiting for another one's cycle.
        hostCycleSlot: await readKnowledgeCycleSlot(new Date()),
      };
      io.stdout(`${JSON.stringify(status, null, args.includes("--json") ? 2 : undefined)}\n`);
      return 0;
    }
    const storage = await openReadOnlyProjectStorage(evidenceRoot);
    try {
      const status = await inspectAutonomousKnowledgeStatus(storage);
      io.stdout(`${JSON.stringify(status, null, args.includes("--json") ? 2 : undefined)}\n`);
      return 0;
    } finally {
      await storage.close();
    }
  } catch (error) {
    writeCommandError(
      io,
      withheldFailure(error, "knowledge_inspection_failed", KNOWLEDGE_BACKGROUND_TEXT.stateUnread),
      { json: args.includes("--json") },
    );
    return 1;
  }
}
