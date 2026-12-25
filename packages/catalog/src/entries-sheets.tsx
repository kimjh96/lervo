// The catalog's entries for the small windows that hold a short form over Lervo, the fields they
// hold, and the one overlay motion they share with the image viewer and the menu.
import { useState } from "react";
import {
  ChooserField,
  EditableName,
  FolderIcon,
  NameField,
  SelectField,
  TextField,
} from "@lervo/ui";

import styles from "./Catalog.module.css";
import type { Entry } from "./entries";
import { ImageViewerDemo, PopoverMenuDemo, SheetDemo } from "./demos";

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
  // A bare field is words in a line of what holds it, which fills and rings, so it shows in one.
  return (
    <span
      className={props.look === "bare" ? styles.fieldLine : undefined}
      style={{ display: "flex", width: "var(--layout-panel-width)" }}
    >
      {props.lines === undefined ? (
        <TextField {...shared} />
      ) : (
        <TextField {...shared} look="boxed" lines={props.lines} />
      )}
    </span>
  );
}

const roles = [
  { value: "reviewer", text: "Release reviewer" },
  { value: "designer", text: "Experience designer" },
  { value: "new", text: "New role…" },
] as const;

/** A role chosen in a sheet's field, kept as the menu changes it. */
function SelectDemo(props: { disabled?: boolean }) {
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

/** A folder chosen in the platform's panel; here a press moves to the next one. */
function ChooserDemo(props: { folder: string; disabled?: boolean }) {
  const [folder, setFolder] = useState(props.folder);
  return (
    <span style={{ display: "flex", flexDirection: "column", width: "var(--layout-panel-width)" }}>
      <ChooserField
        icon={<FolderIcon size="md" />}
        title={`~/Lervo/${folder}`}
        disabled={props.disabled}
        onChoose={() => setFolder(folder === "Lervo" ? "Projects" : "Lervo")}
      >
        {folder}
      </ChooserField>
    </span>
  );
}

/**
 * A name that turns into its field when pressed, in the type of what holds it: a heading, as an
 * agent's name is, or the header's title.
 */
function NameDemo(props: { heading: boolean }) {
  const [name, setName] = useState("Release reviewer");
  const editable = <EditableName name={name} label="Name" action="Rename" onRename={setName} />;
  return props.heading ? <h3 className={styles.nameHeading}>{editable}</h3> : editable;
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
    module: "Overlay",
    name: "Overlay",
    purpose:
      "The one opening and closing every overlay shares: a dialog's layer blurs the window under a veil, glass rises from its scale with its tint and blur, and opening plays the closing backwards over enter.",
    use: [
      "A new overlay inside @lervo/ui, which takes its layer, glass, and backdrop from here",
      "Checking that the sheet, the image viewer, and the menu still open and close alike",
    ],
    avoid: [
      "An overlay that animates its own opening or keeps its own copy of the blur",
      "Fading glass by its opacity, which drops its backdrop blur in WebKit",
    ],
    // Overlay holds no component a feature places by itself; each variant opens one that uses it.
    variants: [
      { name: "Dialog layer: a sheet", render: () => <SheetDemo /> },
      { name: "Image layer: the viewer", render: () => <ImageViewerDemo /> },
      { name: "Glass without a layer: a menu", render: () => <PopoverMenuDemo /> },
    ],
  },
  {
    module: "TextField",
    name: "Text field",
    purpose:
      "A field for words: one line, or a few. Boxed, its fill steps under the pointer and it takes the focus ring inside its edge as it is pressed. Bare, it is only words: the line that holds it fills and draws the ring around itself, the ring only for focus the keyboard moved, until the first key.",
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
  {
    module: "ChoiceField",
    name: "Choice field",
    purpose:
      "A sheet's field that holds a choice rather than words, on a boxed field's height, corner, fill, and edge, with the choice and an arrow. Its fill steps under the pointer and stays so while held, and it takes the focus ring inside its edge. A select field opens the platform's menu of a few known options; a chooser field shows a folder's icon and name, cut to fit, and opens the system panel, with the whole path as its tooltip, never its words.",
    use: [
      "A sheet's choice under its label, such as the role a hire takes: a select field",
      "Where a new project goes, which the system folder panel changes: a chooser field",
    ],
    avoid: [
      "A filter or a choice in a card's action bar, which a Select chip offers",
      "Two or three choices seen at once, which a segmented control shows",
      "A path typed by hand, which a text field holds",
    ],
    variants: [
      { name: "Select", render: () => <SelectDemo /> },
      { name: "Select, disabled", render: () => <SelectDemo disabled /> },
      { name: "Chooser", render: () => <ChooserDemo folder="Lervo" /> },
      {
        name: "Chooser, long name cut",
        render: () => (
          <ChooserDemo folder="lervo-ade-orca-claude-ade-design-system-audit-of-every-raw-control" />
        ),
      },
      { name: "Chooser, disabled", render: () => <ChooserDemo folder="Lervo" disabled /> },
    ],
  },
  {
    module: "NameField",
    name: "Name field",
    purpose:
      "A name edited in place, in its own type: it opens with the whole name selected, Return or leaving keeps the new name, and Escape keeps the old one. Its place draws the quiet fill around the words, and the ring only when the keyboard opened it, until the first key.",
    use: [
      "Renaming a project's row, which its menu opens in place",
      "The field an editable name turns into, which draws it in the name's look",
    ],
    avoid: [
      "A name that is pressed to rename it, which an editable name draws",
      "A new thing's name, which a sheet's boxed text field asks for",
      "Words a person writes, which a text field or the input card holds",
    ],
    // A field opens focused, which would take the catalog's focus as it loads; it shows here as
    // the field an editable name opens.
    variants: [
      { name: "Opened from a name: press it", render: () => <NameDemo heading={false} /> },
    ],
  },
  {
    module: "EditableName",
    name: "Editable name",
    purpose:
      "A name pressed to rename it where it shows, in the type of what holds it. Under the pointer it takes the quiet fill its field edits in, a press keeps that fill, and the keyboard's focus draws the ring inside it; Return or Space opens the field with the ring until its first key.",
    use: ["A conversation's title in its header", "An agent's name at the head of its profile"],
    avoid: [
      "A name that cannot change, which stays text",
      "A row's name, which its menu renames, so a press still opens the row",
    ],
    variants: [
      { name: "In a heading", render: () => <NameDemo heading /> },
      { name: "In a line", render: () => <NameDemo heading={false} /> },
    ],
  },
];
