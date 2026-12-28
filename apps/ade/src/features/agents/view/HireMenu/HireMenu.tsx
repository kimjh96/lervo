import type { AgentSummary, HireableRole } from "@lervo/session-host-contract";
import { type IntlShape, useIntl } from "react-intl";
import { PopoverMenu, type PopoverMenuEntry } from "@lervo/ui";

import { openHireSheet } from "../../model/sheets";
import { roleSummary } from "./role-summary";

/** The control the hire menu hangs from, and what it offers. */
export interface HireMenuProps {
  control: HTMLElement;
  openedByKey: boolean;
  roles: readonly HireableRole[];
  team: readonly AgentSummary[];
  /** Whether the core adds a role the project lacks as the agent is hired (ADR-0662). */
  addsRoles: boolean;
  onClose: () => void;
}

/** The menu the sidebar's plus opens to hire an agent by role (Lervo ADE agents, "Hiring"). */
export function HireMenu(props: HireMenuProps) {
  const intl = useIntl();
  return (
    <PopoverMenu
      control={props.control}
      label={intl.formatMessage({ id: "agents.hire" })}
      openedByKey={props.openedByKey}
      wide
      items={hireMenu(intl, props.roles, props.team, props.addsRoles)}
      onClose={props.onClose}
    />
  );
}

/**
 * The hire menu's items: the roles of agents the team has under "On the team", then the other
 * roles and a new role under "Other roles", each group in the roles' own order (the approved menu
 * mockup, 2026-12-04). A group with no role shows no caption.
 */
function hireMenu(
  intl: IntlShape,
  roles: readonly HireableRole[],
  team: readonly AgentSummary[],
  addsRoles: boolean,
): PopoverMenuEntry[] {
  const held = new Set(team.map((agent) => agent.roleId));
  const item = (role: HireableRole) => ({
    text: role.name,
    detail: roleSummary(intl, role.roleId, role.description),
    run: () => openHireSheet(role.roleId),
  });
  const onTeam = roles.filter((role) => held.has(role.roleId)).map(item);
  const others = [
    ...roles.filter((role) => !held.has(role.roleId)).map(item),
    // A role the project lacks is added from a template as the agent is hired (ADR-0662).
    ...(addsRoles
      ? [
          {
            text: intl.formatMessage({ id: "agents.hire.newRole" }),
            detail: intl.formatMessage({ id: "agents.hire.newRole.detail" }),
            run: () => openHireSheet(null),
          },
        ]
      : []),
  ];
  const group = (heading: string, items: readonly PopoverMenuEntry[]) =>
    items.length === 0 ? [] : [{ heading }, ...items];
  return [
    ...group(intl.formatMessage({ id: "agents.hire.onTeam" }), onTeam),
    ...group(intl.formatMessage({ id: "agents.hire.otherRoles" }), others),
  ];
}
