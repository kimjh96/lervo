import { useMemo, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { InlineAlert, ListRow, PlusIcon, Presence, SectionHeading } from "@lervo/ui";

import { ChunkFailure, VIEW_UNAVAILABLE } from "../../../../chunks";
import { useApplicationCommands } from "../../../../ports";
import { useWorkspaceStore } from "../../../workspaces";
import { hireAgent } from "../../model/controller";
import { productOwnerRole, teamAgents } from "../../model/decisions";
import { useAgentStore } from "../../model/store";
import styles from "./TeamSection.module.css";
import { HireMenu } from "../HireMenu/LazyHireMenu";
import { AgentRows } from "../AgentRows/AgentRows";

/** The team's rows, the hire menu, and a failure, once the project's list is known. */
export function TeamSection(props: { shown: string }) {
  const intl = useIntl();
  const commands = useApplicationCommands();
  const { agents, roles, failure } = useAgentStore();
  const [menuAt, setMenuAt] = useState<{ control: HTMLElement; byKey: boolean } | null>(null);
  const { shown } = props;
  // Kept as one array per change of the agents, so its rows can tell departures from renders.
  const team = useMemo(() => teamAgents(agents), [agents]);
  const owner = productOwnerRole(roles);
  const addsRoles = useWorkspaceStore(
    (store) => store.advertisedCommands?.includes("role.add") === true,
  );
  const hire = (roleId: string) => void hireAgent(commands, shown, roleId);

  return (
    <section aria-label={intl.formatMessage({ id: "agents.label" })}>
      <SectionHeading
        label={intl.formatMessage({ id: "agents.label" })}
        add={{
          label: intl.formatMessage({ id: "agents.hire" }),
          onClick: (event) =>
            setMenuAt({
              control: event.currentTarget,
              byKey: event.detail === 0,
            }),
        }}
      />
      <Presence contentKey={shown}>
        <div className={styles.rows}>
          <AgentRows team={team} />
          <Presence>
            {team.length === 0 && owner !== undefined ? (
              <ListRow
                current={false}
                quiet
                onClick={() => hire(owner.roleId)}
                leading={<PlusIcon size="md" />}
                label={<FormattedMessage id="agents.hireProductOwner" />}
              />
            ) : null}
          </Presence>
        </div>
      </Presence>
      <Presence dwell={false} className={styles.failure}>
        {failure === null ? null : failure === VIEW_UNAVAILABLE ? (
          <ChunkFailure code={failure} size="caption" place="inline" />
        ) : (
          <InlineAlert size="caption">
            <FormattedMessage id="agents.failed" values={{ code: failure }} />
          </InlineAlert>
        )}
      </Presence>
      {/* motion: Overlays: command palette, menus, popovers */}
      {menuAt === null || roles.length === 0 ? null : (
        <HireMenu
          control={menuAt.control}
          openedByKey={menuAt.byKey}
          roles={roles}
          team={team}
          addsRoles={addsRoles}
          onClose={() => setMenuAt(null)}
        />
      )}
    </section>
  );
}
