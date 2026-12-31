import { Presence } from "@lervo/ui";

import { useWorkspaceStore } from "../../../workspaces";
import { teamShown, useAgentStore } from "../../model/store";
import { TeamSection } from "../TeamSection";

/**
 * The selected project's team under the switcher (Lervo ADE agents, "The sidebar"), in the order it
 * was hired, and the plus that hires by role from the interface's own menu, hung below it. Lervo's
 * own maintenance agents are not the team and do not show. A project without team agents
 * offers one row that hires a product owner. An older core that answers no agent command shows
 * nothing. `bindTeam` asks for the list.
 */
export function AgentList(props: { projectId: string | null }) {
  const { projectId } = props;
  const advertised = useWorkspaceStore((store) => store.advertisedCommands);
  // Nothing shows until a list is known, the one kept from the last launch or the core's, or the
  // core's failed after its last try, so no heading stands over nothing. A list that comes to a
  // sidebar already in view opens its space as it fades in, together with the conversations'
  // heading, so the rows below slide once instead of jumping (ADE motion, "Space").
  const ready = useAgentStore((store) => teamShown(store, advertised, projectId));
  const shown = useAgentStore((store) => store.projectId);
  return <Presence>{ready && shown !== null ? <TeamSection shown={shown} /> : null}</Presence>;
}
