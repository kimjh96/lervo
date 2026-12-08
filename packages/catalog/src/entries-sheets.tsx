// The catalog's entries for the small windows that hold a short form over Lervo, the fields they
// hold, and the one overlay motion they share with the image viewer and the menu.
import { useState } from "react";
import { NameField, TextField } from "@lervo/ui";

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

/**
 * A name that turns into its field when pressed, as a conversation's title does; a click with no
 * pointer behind it, Return or Space on the name, opens it as the keyboard's.
 */
function NameDemo() {
  const [name, setName] = useState("Release reviewer");
  const [editing, setEditing] = useState<{ keyboard: boolean } | null>(null);
  return editing === null ? (
    <button
      type="button"
      className={styles.name}
      onClick={(event) => setEditing({ keyboard: event.detail === 0 })}
    >
      {name}
    </button>
  ) : (
    <NameField
      name={name}
      label="Name"
      className={`${styles.name} ${styles.nameField}`}
      keyboard={editing.keyboard}
      onDone={(renamed) => {
        setEditing(null);
        if (renamed !== null) setName(renamed);
      }}
    />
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
    module: "NameField",
    name: "Name field",
    purpose:
      "A name edited in place, in its own type: it opens with the whole name selected, Return or leaving keeps the new name, and Escape keeps the old one. Its place draws the quiet fill around the words, and the ring only when the keyboard opened it, until the first key.",
    use: [
      "Renaming what the name belongs to where it shows: a conversation's title, an agent's name, or a project's row",
    ],
    avoid: [
      "A new thing's name, which a sheet's boxed text field asks for",
      "Words a person writes, which a text field or the input card holds",
    ],
    variants: [
      { name: "Press the name, or Tab to it and press Return", render: () => <NameDemo /> },
    ],
  },
];
