import { useState } from "react";
import { TextField } from "@lervo/ui";
import styles from "../Catalog/Catalog.module.css";

/** A field that keeps what is typed into it, from `start`. */
export function FieldDemo(props: {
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
