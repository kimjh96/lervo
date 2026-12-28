import { realpath } from "node:fs/promises";

import { loadProjectManifest } from "@lervo/project";

import { CommandUsageError, withheldFailure, writeCommandError } from "./command-error-output.js";
import { formatContinuityDoctor } from "./knowledge-convergence-doctor-format.js";
import { inspectContinuityDoctor } from "./knowledge-convergence-doctor-inspection.js";
import type { CliIo } from "./types.js";
import { KNOWLEDGE_BACKGROUND_TEXT } from "./knowledge-background-text.js";

const usage = "Usage: lervo knowledge convergence doctor [--json]";

/**
 * `lervo knowledge convergence doctor`: read-only continuity report for every repository on
 * this host. Exit 0 only when nothing needs attention or an owner decision.
 */
export async function runKnowledgeConvergenceDoctorCommand(
  args: readonly string[],
  io: CliIo,
): Promise<number> {
  if (args.some((arg) => arg !== "--json")) {
    writeCommandError(io, new CommandUsageError(KNOWLEDGE_BACKGROUND_TEXT.wrongDoctorLine), {
      json: args.includes("--json"),
      usage,
    });
    return 1;
  }
  try {
    const current = await loadProjectManifest(io.cwd)
      .then(() => realpath(io.cwd))
      .catch(() => null);
    const report = await inspectContinuityDoctor({ currentRoot: current });
    io.stdout(
      args.includes("--json")
        ? `${JSON.stringify(report, null, 2)}\n`
        : formatContinuityDoctor(report),
    );
    return report.status === "healthy" ? 0 : 1;
  } catch (error) {
    writeCommandError(
      io,
      withheldFailure(
        error,
        "knowledge_continuity_doctor_failed",
        KNOWLEDGE_BACKGROUND_TEXT.hostUninspected,
      ),
      { json: args.includes("--json") },
    );
    return 1;
  }
}
