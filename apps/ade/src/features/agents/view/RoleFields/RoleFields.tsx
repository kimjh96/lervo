import { FormattedMessage, useIntl } from "react-intl";
import { SheetField, TextField } from "@lervo/ui";
import { type RoleWords } from "./role-words";

/**
 * A role's name and what it does, as the hire sheet asks them of a new role and the role sheet
 * changes them (Lervo ADE agents, "Roles"). The name names the specialty, never a person.
 */
export function RoleFields(props: {
  words: RoleWords;
  disabled: boolean;
  onChange: (words: RoleWords) => void;
}) {
  const intl = useIntl();
  const { words } = props;
  return (
    <>
      <SheetField label={<FormattedMessage id="agents.sheet.roleName" />}>
        <TextField
          look="boxed"
          value={words.name}
          maxLength={100}
          placeholder={intl.formatMessage({ id: "agents.sheet.roleName.placeholder" })}
          disabled={props.disabled}
          onChange={(name) => props.onChange({ ...words, name })}
        />
      </SheetField>
      <SheetField label={<FormattedMessage id="agents.sheet.roleDescription" />}>
        <TextField
          look="boxed"
          lines={3}
          value={words.description}
          maxLength={1000}
          placeholder={intl.formatMessage({ id: "agents.sheet.roleDescription.placeholder" })}
          disabled={props.disabled}
          onChange={(description) => props.onChange({ ...words, description })}
        />
      </SheetField>
    </>
  );
}
