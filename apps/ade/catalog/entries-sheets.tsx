// The catalog's entries for the small windows that hold a short form over Lervo, and the fields
// they hold.
import { useState } from "react";
import { TextField } from "@lervo/ui";

import type { Entry } from "./entries";
import { SheetDemo } from "./demos";

/** A field that keeps what is typed into it, from `start`. */
function FieldDemo(props: {
  start: string;
  look: "boxed" | "bare";
  lines?: number;
  placeholder: string;
  disabled?: boolean;
}) {
  const [value, setValue] = useState(props.start);
  const shared = {
    look: props.look,
    value,
    onChange: setValue,
    label: "Name",
    placeholder: props.placeholder,
    disabled: props.disabled,
  } as const;
  return (
    <span style={{ display: "flex", width: "var(--layout-panel-width)" }}>
      {props.lines === undefined ? (
        <TextField {...shared} />
      ) : (
        <TextField {...shared} look="boxed" lines={props.lines} />
      )}
    </span>
  );
}

export const sheetEntries: readonly Entry[] = [
  {
    module: "Sheet",
    name: "Sheet",
    purpose: "A small glass window over Lervo with a heading, labeled fields, and its actions.",
    use: ["A short form the person fills in once, such as hiring an agent or a new project"],
    avoid: [
      "A choice a menu offers",
      "Anything the person reads while working, which belongs in a view",
    ],
    variants: [{ name: "Hire an Agent", render: () => <SheetDemo /> }],
  },
  {
    module: "TextField",
    name: "Text field",
    purpose:
      "A field for words: one line, or a few. Its edge steps under the pointer, and it takes the focus ring inside its edge as it is pressed.",
    use: [
      "A sheet's named value, boxed, under its label",
      "A description of a few lines, boxed and multiline",
      "Words written inside a line, bare, such as a question's Other",
    ],
    avoid: [
      "An instruction or a reply with its actions, which the input card holds",
      "A choice of a few known values, which a menu or a segmented control offers",
    ],
    variants: [
      {
        name: "Boxed",
        render: () => (
          <FieldDemo look="boxed" start="" placeholder="For example, Release reviewer" />
        ),
      },
      {
        name: "Boxed, filled",
        render: () => <FieldDemo look="boxed" start="Release reviewer" placeholder="" />,
      },
      {
        name: "Multiline",
        render: () => (
          <FieldDemo
            look="boxed"
            lines={3}
            start="Reviews each release before it is tagged, and names the commit it checked."
            placeholder=""
          />
        ),
      },
      {
        name: "Bare",
        render: () => <FieldDemo look="bare" start="" placeholder="Other" />,
      },
      {
        name: "Disabled",
        render: () => <FieldDemo look="boxed" start="Release reviewer" placeholder="" disabled />,
      },
    ],
  },
];
