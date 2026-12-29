// The person changes an agent's image in its profile (Lervo ADE agents, "The profile"). Only the
// profile, which loads on its own, offers it, so it stays apart from the reading of every listed
// agent's image that runs from launch.
import type { ApplicationCommands } from "../../../ports";
import { bytesOf, keepMark } from "../../projects/model";
import { changeAgent } from "./agent-changes";
import { refreshProjectAgents } from "./listing";
import type { AgentMarkDependencies } from "./marks";
import { useAgentStore } from "./store";

/** Opens the image panel and sets the chosen image as the agent's; rejects on failure. */
export async function chooseAgentMark(
  dependencies: AgentMarkDependencies,
  projectId: string,
  agent: { agentId: string; revision: number },
  title: string,
): Promise<void> {
  const path = await dependencies.choosers.image(title);
  if (path === null) return;
  const data = await dependencies.images.prepareMark(await dependencies.files.readImage(path));
  const { agent: changed } = await dependencies.commands.run("agent.mark.set", {
    projectId,
    agentId: agent.agentId,
    revision: agent.revision,
    data,
  });
  // The thumbnail comes from the prepared bytes, so the image shows without reading it back, and
  // the agent takes it at once rather than after its list arrives again.
  if (changed.mark !== null && changed.mark !== undefined)
    await keepMark(
      dependencies,
      changed.mark.sha256,
      new Blob([bytesOf(data)], { type: changed.mark.mediaType }),
    );
  const shown = useAgentStore.getState();
  if (shown.projectId === projectId)
    useAgentStore.setState({
      agents: shown.agents.map((item) =>
        item.agentId === agent.agentId ? { ...item, mark: changed.mark ?? null } : item,
      ),
    });
  await refreshProjectAgents(dependencies.commands, projectId);
}

/** Clears the agent's image, so its first letter shows again; rejects on failure. */
export async function clearAgentMark(
  commands: ApplicationCommands,
  projectId: string,
  agent: { agentId: string; revision: number },
): Promise<void> {
  await changeAgent(commands, projectId, agent.agentId, { mark: null }, () =>
    commands.run("agent.mark.clear", {
      projectId,
      agentId: agent.agentId,
      revision: agent.revision,
    }),
  );
}
