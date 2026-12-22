// Where a hosted workspace was prepared: its newest launch record and its registered repository.
import { CommandFailure } from "./command-error-output.js";
import type { HostedPlace } from "./hosted-launch-records.js";

export interface WorkspaceLocation {
  latestLaunch(workspaceId: string): Promise<HostedPlace | null>;
  repositoryRoot(projectId: string): Promise<string | null>;
}

export async function locateHostedWorkspace(workspaceId: string, reads: WorkspaceLocation) {
  const launch = await reads.latestLaunch(workspaceId);
  const root = launch === null ? null : await reads.repositoryRoot(launch.projectId);
  if (launch === null || root === null)
    throw new CommandFailure(
      "workspace_not_found",
      "No hosted workspace with that ID was prepared in a registered repository on this host.",
      { workspaceId },
    );
  return { launch, root };
}
