import type { AgentSummary } from "@lervo/session-host-contract";
import { FormattedMessage, useIntl } from "react-intl";
import { Button, Presence, Select } from "@lervo/ui";

import { useApplicationCommands } from "../../../../ports";
import { useWorkspaceStore } from "../../../workspaces";
import { moveAgentRole, ownRole } from "../../model/roles";
import { openRoleSheet } from "../../model/sheets";
import { useAgentStore } from "../../model/store";
import { ProfileChoices } from "../ProfileChoices/ProfileChoices";
import { ProfileNote } from "../ProfileNote/ProfileNote";
import { ProfileSection } from "../ProfileSection/ProfileSection";

/**
 * The agent's role in its profile (Lervo ADE agents, "The profile"; ADR-0662): a menu that moves
 * the agent to another role, keeping its name and what it learned, and "Edit Role" for a role the
 * project wrote itself. A core that does not advertise `agent.role` shows none of it; the role's
 * name stays under the agent's name.
 */
export function RoleSection(props: {
  agent: AgentSummary;
  projectId: string;
  run: (change: () => Promise<void>) => void;
}) {
  const intl = useIntl();
  const commands = useApplicationCommands();
  const roles = useAgentStore((store) => store.roles);
  const advertised = useWorkspaceStore((store) => store.advertisedCommands);
  const { agent, projectId, run } = props;
  if (advertised?.includes("agent.role") !== true) return null;
  const role = roles.find((item) => item.roleId === agent.roleId);
  const edits = advertised.includes("role.edit") && ownRole(role);
  const choose = (roleId: string) => {
    const next = roles.find((item) => item.roleId === roleId);
    if (next !== undefined && roleId !== agent.roleId)
      run(() => moveAgentRole(commands, projectId, agent, next));
  };
  return (
    <ProfileSection label={intl.formatMessage({ id: "agents.profile.role" })}>
      <ProfileChoices>
        <Select
          label={intl.formatMessage({ id: "agents.profile.role" })}
          value={agent.roleId}
          options={roles.map((item) => ({ value: item.roleId, text: item.name }))}
          onChange={choose}
        />
        {/* "Edit Role" arrives with the roles' list or the core's commands when they land after
            the profile painted, and opens its place (ADE motion, rules 4 and 5). */}
        <Presence as="span" enterOnMount={false}>
          {edits ? (
            <Button variant="secondary" onClick={() => openRoleSheet(agent.roleId)}>
              <FormattedMessage id="agents.profile.role.edit" />
            </Button>
          ) : null}
        </Presence>
      </ProfileChoices>
      <ProfileNote>
        <FormattedMessage id="agents.profile.role.note" />
      </ProfileNote>
    </ProfileSection>
  );
}
