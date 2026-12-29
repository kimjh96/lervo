import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { RepositoryKnowledgeError } from "@lervo/repository-knowledge";
import { readTerminalSkillUsage } from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import { foregroundKnowledgeMaterializationSettlement } from "./knowledge-materialization-wait.js";
import { unstoredPreparationCacheLine } from "./knowledge-query-output.js";
import { terminalUsage } from "./terminal-command-usage.js";
import { inspectTerminalLifecycle } from "./terminal-lifecycle-inspection.js";
import { resolveTerminalRepositoryRoot } from "./terminal-repository-root.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

/** `lervo terminal status`: whether this repository's hooks and activation are current. */
export async function runTerminalStatusCommand(args: string[], io: CliIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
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
      undefined,
      {
        keepReadings: (unstored) => {
          for (const cache of unstored)
            io.stderr(`${unstoredPreparationCacheLine(cache, "status")}\n`);
        },
      },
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
