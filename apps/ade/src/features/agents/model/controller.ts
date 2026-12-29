import { type ApplicationCommands, failureCode } from "../../../ports";
import { refreshProjectAgents } from "./listing";
import { useAgentStore } from "./store";

/** Hires an agent of the role for the owner, then lists the project's agents again. */
export async function hireAgent(
  commands: ApplicationCommands,
  projectId: string,
  roleId: string,
): Promise<void> {
  useAgentStore.setState({ failure: null });
  try {
    await commands.run("agent.hire", { projectId, role: roleId });
  } catch (failure) {
    useAgentStore.setState({ failure: failureCode(failure) });
    return;
  }
  await refreshProjectAgents(commands, projectId);
}
