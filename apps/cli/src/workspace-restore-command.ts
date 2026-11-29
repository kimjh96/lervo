// `lervo workspace restore`: opens a new workspace with a retired workspace's kept changes from the
// terminal, as the ADE's `workspace.restore` command does (Lervo ADE sessions, "Restoring a
// removed workspace").
import { parseArgs } from "node:util";

import { CommandFailure, writeCommandError } from "./command-error-output.js";
import type { CliIo } from "./types.js";
import { restoreRetiredWorkspace } from "./workspace-restore.js";
import { workspaceRestoreEffects } from "./workspace-restore-effects.js";

export const workspaceRestoreUsage = `  lervo workspace restore --workspace <workspace-id> [--json]`;

export async function runWorkspaceRestoreCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseArgs({
    args,
    strict: true,
    options: { workspace: { type: "string" }, json: { type: "boolean" } },
  });
  const json = values.json === true;
  try {
    if (values.workspace === undefined)
      throw new CommandFailure("workspace_not_found", "--workspace is required.");
    const result = await restoreRetiredWorkspace(values.workspace, workspaceRestoreEffects());
    io.stdout(
      json
        ? `${JSON.stringify(result, null, 2)}\n`
        : `Restored ${result.restoredFrom} as a new workspace.\nworkspace: ${result.workspaceId}\nbranch: ${result.branch}\nworkstream: ${result.workstreamId}\nsession: ${result.sessionId}\n`,
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { json });
    return 1;
  }
}
