import { type HostFeature, useHostKnows } from "../../connection";
import { useWorkspaceStore } from "../../workspaces";

/** Whether the session host knows `feature` and the core advertises `command`. */
export function useBothKnow(feature: HostFeature, command: string): boolean {
  const host = useHostKnows(feature);
  const core = useWorkspaceStore((store) => store.advertisedCommands?.includes(command) === true);
  return host && core;
}
