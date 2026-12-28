import { useEffect } from "react";
import { Presence } from "@lervo/ui";

import { useApplicationCommands } from "../../../../ports";
import { useWorkspaceStore } from "../../../workspaces";
import { showProjectAgents } from "../../model/listing";
import { managesAgents } from "../../model/decisions";
import { listSettled, useAgentStore } from "../../model/store";
import { TeamSection } from "../TeamSection/TeamSection";

/**
 * The selected project's team under the switcher (Lervo ADE agents, "The sidebar"), in the order it
 * was hired, and the plus that hires by role from the interface's own menu, hung below it. Lervo's
 * own maintenance agents are not the team and do not show. A project without team agents
 * offers one row that hires a product owner. An older core that answers no agent command shows
 * nothing.
 */
export function AgentList(props: { projectId: string | null }) {
  const commands = useApplicationCommands();
  const advertised = useWorkspaceStore((store) => store.advertisedCommands);
  const managed = managesAgents(advertised);
  const settled = useAgentStore(listSettled);
  const shown = useAgentStore((store) => store.projectId);
  const { projectId } = props;

  // The lists reload on every connection and after each change; the agents follow them, so a
  // list asked before the session host connected never stays unanswered.
  useEffect(() => {
    if (managed && projectId !== null) void showProjectAgents(commands, projectId);
  }, [advertised, commands, managed, projectId]);

  // Nothing shows until the first list is known, or failed after its last try, so no heading
  // stands over nothing. The list then opens its space as it fades in, together with the
  // conversations' heading, so the rows below slide once instead of jumping (ADE motion, "Space").
  const ready = managed && projectId !== null && settled && shown !== null;
  return <Presence>{ready ? <TeamSection shown={shown} /> : null}</Presence>;
}
