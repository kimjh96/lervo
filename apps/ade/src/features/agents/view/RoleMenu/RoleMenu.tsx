import type { HireableRole } from "@lervo/session-host-contract";
import { SelectField } from "@lervo/ui";

/** The roles to choose from, as a sheet's field holds them. */
export function RoleMenu(props: {
  roles: readonly HireableRole[];
  value: string;
  disabled: boolean;
  /** One more choice after the roles, such as a new role. */
  extra?: { readonly value: string; readonly text: string };
  onChange: (roleId: string) => void;
}) {
  const choices = [
    ...props.roles.map((role) => ({ value: role.roleId, text: role.name })),
    ...(props.extra === undefined ? [] : [props.extra]),
  ];
  return (
    <SelectField
      value={props.value}
      options={choices}
      disabled={props.disabled}
      onChange={props.onChange}
    />
  );
}
