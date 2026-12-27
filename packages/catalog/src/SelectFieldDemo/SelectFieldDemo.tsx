import { useState } from "react";
import { SelectField } from "@lervo/ui";

const roles = [
  { value: "reviewer", text: "Release reviewer" },
  { value: "designer", text: "Experience designer" },
  { value: "new", text: "New role…" },
] as const;

/** A role chosen in a sheet's field, kept as the menu changes it. */
export function SelectFieldDemo(props: { disabled?: boolean }) {
  const [role, setRole] = useState<string>(roles[0].value);
  return (
    <span style={{ display: "flex", flexDirection: "column", width: "var(--layout-panel-width)" }}>
      <SelectField
        label="Role"
        value={role}
        options={roles}
        disabled={props.disabled}
        onChange={setRole}
      />
    </span>
  );
}
