import { loadProjectManifest } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import {
  acknowledgeLocalBaseMove,
  readConvergenceOwnerFence,
  readConvergenceOwnerHost,
} from "@lervo/repository-knowledge-runtime";

import { convergenceOwnerRemediation } from "./knowledge-convergence-owner-remediation.js";
import { createKnowledgeConvergenceOwnership } from "./knowledge-convergence-ownership.js";
import type { CliIo } from "./types.js";

const usage = "Usage: lervo knowledge convergence owner <status|release|acknowledge> [--json]\n";
const ACTIONS = new Set(["status", "release", "acknowledge"]);

/**
 * `status` reports this host's identity and latest ownership verdict without contacting the Hub.
 * `release` hands a held Hub lease to a peer: this host yields for one lease lifetime.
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
    io.stderr(usage);
    return 1;
  }
  const indent = args.includes("--json") ? 2 : undefined;
  const print = (value: unknown) => io.stdout(`${JSON.stringify(value, null, indent)}\n`);
  try {
    if (action === "status") {
      const host = await readConvergenceOwnerHost(io.cwd);
      const verdict = (await readConvergenceOwnerFence(io.cwd))?.verdict ?? null;
      const projectId = await loadProjectManifest(io.cwd).then(
        (manifest) => manifest.projectId,
        () => null,
      );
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
        remediation:
          verdict === null
            ? null
            : convergenceOwnerRemediation(
                verdict,
                host?.config.coordination.mode === "hub" && projectId !== null
                  ? { projectId, destinationId: host.config.coordination.hub.destinationId }
                  : null,
              ),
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
      const { verdict, hubReleased } = await createKnowledgeConvergenceOwnership(storage).release();
      print({ status: "yielding", hubReleased, verdict });
      return 0;
    } finally {
      await storage.close();
    }
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    io.stderr(
      `${typeof code === "string" && /^[a-z][a-z0-9_]{0,127}$/u.test(code) ? code : "convergence_owner_command_failed"}\n`,
    );
    return 1;
  }
}
