import { openProjectStorage } from "@lervo/project-storage";
import {
  acknowledgeLocalBaseMove,
  readConvergenceOwnerFence,
  readConvergenceOwnerHost,
} from "@lervo/repository-knowledge-runtime";

import { CommandUsageError, withheldFailure, writeCommandError } from "./command-error-output.js";
import { convergenceOwnerRemediation } from "./knowledge-convergence-owner-remediation.js";
import { createKnowledgeConvergenceOwnership } from "./knowledge-convergence-ownership.js";
import type { CliIo } from "./types.js";
import { KNOWLEDGE_BACKGROUND_TEXT } from "./knowledge-background-text.js";

const usage = "Usage: lervo knowledge convergence owner <status|release|acknowledge> [--json]";
const ACTIONS = new Set(["status", "release", "acknowledge"]);

/**
 * `status` reports this host's identity and latest ownership verdict. `release` makes this host
 * yield for one lease lifetime.
 * `acknowledge` ends the notice of the last move that rewrote the base branch (ADR-0704). ADR-0708
 * retired knowledge publication with its `publish` action.
 */
export async function runKnowledgeConvergenceOwnerCommand(
  args: readonly string[],
  io: CliIo,
): Promise<number> {
  const action = args[0];
  if (
    action === undefined ||
    !ACTIONS.has(action) ||
    args.slice(1).some((arg) => arg !== "--json")
  ) {
    writeCommandError(io, new CommandUsageError(KNOWLEDGE_BACKGROUND_TEXT.wrongOwnerLine), {
      json: args.includes("--json"),
      usage,
    });
    return 1;
  }
  const indent = args.includes("--json") ? 2 : undefined;
  const print = (value: unknown) => io.stdout(`${JSON.stringify(value, null, indent)}\n`);
  try {
    if (action === "status") {
      const host = await readConvergenceOwnerHost(io.cwd);
      const verdict = (await readConvergenceOwnerFence(io.cwd))?.verdict ?? null;
      print({
        host:
          host === null
            ? null
            : {
                hostHash: host.hostHash,
                hostLabel: host.config.hostLabel,
                mode: host.config.coordination.mode,
              },
        verdict,
        remediation: verdict === null ? null : convergenceOwnerRemediation(verdict),
      });
      return 0;
    }
    if (action === "acknowledge") {
      const record = await acknowledgeLocalBaseMove(io.cwd);
      print({ schemaVersion: 1, localBaseMove: record.acknowledgedMove ?? null });
      return 0;
    }
    const storage = await openProjectStorage(io.cwd);
    try {
      const { verdict } = await createKnowledgeConvergenceOwnership(storage).release();
      print({ status: "yielding", verdict });
      return 0;
    } finally {
      await storage.close();
    }
  } catch (error) {
    writeCommandError(
      io,
      withheldFailure(
        error,
        "convergence_owner_command_failed",
        KNOWLEDGE_BACKGROUND_TEXT.ownerActionUnfinished(action),
      ),
      { json: args.includes("--json") },
    );
    return 1;
  }
}
