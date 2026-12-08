import { useCallback, useRef, useState } from "react";

import { NameField } from "../NameField";
import styles from "./EditableName.module.css";

/**
 * A name renamed where it shows (ADE craft rules, 12), such as a conversation's title or an
 * agent's name: pressing it turns it into a `NameField` in the same type and place; Return or
 * leaving the field renames, and Escape keeps the name. It takes its type from what holds it, so
 * a heading's name stays a heading's.
 *
 * At rest it reads as the name. Under the pointer it takes the quiet fill the field shows,
 * reaching out by its padding so not one glyph moves, and a press steps that fill. The keyboard's
 * focus draws the ring inside the fill, and a field the keyboard opened, by Return or Space, keeps
 * the ring until its first key (ADE patterns, "Focus is always visible"; mockup ade-text-field).
 * Return or Escape gives the focus back to the name.
 */
export function EditableName(props: {
  name: string;
  /** The field's accessible name, such as "Conversation title". */
  label: string;
  /** The name's tooltip, which says what pressing it does, such as "Rename". */
  action: string;
  maxLength?: number | undefined;
  /** Receives a changed, non-empty name; an unchanged or empty one renames nothing. */
  onRename: (name: string) => void;
}) {
  // Whether the name is being edited, and whether the keyboard pressed it, which a click with no
  // pointer behind it, Return or Space on the focused name, tells.
  const [editing, setEditing] = useState<{ keyboard: boolean } | null>(null);
  // A field Return or Escape ended still held the focus, which goes back to the name so the
  // keyboard keeps its place; a field left by moving the focus leaves it where it went.
  const refocus = useRef(false);
  const focusOnReturn = useCallback((name: HTMLButtonElement | null) => {
    if (name === null || !refocus.current) return;
    refocus.current = false;
    name.focus();
  }, []);
  // motion: Renaming in place
  return editing !== null ? (
    <NameField
      name={props.name}
      label={props.label}
      className={`${styles.name} ${styles.field}`}
      maxLength={props.maxLength}
      keyboard={editing.keyboard}
      onDone={(renamed, left) => {
        refocus.current = !left;
        setEditing(null);
        if (renamed !== null) props.onRename(renamed);
      }}
    />
  ) : (
    <button
      ref={focusOnReturn}
      type="button"
      className={styles.name}
      title={props.action}
      onClick={(event) => setEditing({ keyboard: event.detail === 0 })}
    >
      {props.name}
    </button>
  );
}
