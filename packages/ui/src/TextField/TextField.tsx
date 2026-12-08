import { type KeyboardEvent, type Ref, useEffect, useState } from "react";

import { focusFromKeyboard, watchFocusModality } from "../focus";

import styles from "./TextField.module.css";

interface Common {
  /**
   * `boxed`: a field on a sheet's glass, with the input's fill and a faint edge; it draws its own
   * ring. `bare`: words that read as one more line of what holds it, such as a question's "Other"
   * row, with no fill, padding, or ring of their own: the row it sits in fills under the pointer
   * and the focus, and draws the ring around itself while the field carries
   * `data-keyboard-focus` (mockup ade-text-field).
   */
  look: "boxed" | "bare";
  value: string;
  onChange: (value: string) => void;
  /** The accessible name, when no visible label, such as a sheet field's, wraps the field. */
  label?: string | undefined;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  maxLength?: number | undefined;
  spellCheck?: boolean | undefined;
}

/** One line of words. */
interface SingleLine extends Common {
  lines?: undefined;
  ref?: Ref<HTMLInputElement> | undefined;
  /** Enter, outside an input method's composition, as a form's submit. */
  onEnter?: (() => void) | undefined;
}

/** A few lines of words, such as a description; Enter starts a new line. */
interface Multiline extends Common {
  look: "boxed";
  /** The lines the field shows before it scrolls. */
  lines: number;
}

/** What both forms set on their element from the common props and the keyboard's ring. */
const sharedOf = (props: Common, ring: ReturnType<typeof useKeyboardRing>) => ({
  ...ring,
  className: styles.field,
  "data-look": props.look,
  value: props.value,
  "aria-label": props.label,
  placeholder: props.placeholder,
  disabled: props.disabled,
  maxLength: props.maxLength,
  spellCheck: props.spellCheck,
});

/**
 * Whether the keyboard moved the focus into the field, until its first key or until it leaves: a
 * text field matches `:focus-visible` on every press, so the field marks this with
 * `data-keyboard-focus` instead, as an input card and a name edited in place do (ADE patterns,
 * "Focus is always visible").
 */
function useKeyboardRing() {
  const [ring, setRing] = useState(false);
  useEffect(() => watchFocusModality(), []);
  return {
    "data-keyboard-focus": ring ? "" : undefined,
    onFocus: () => setRing(focusFromKeyboard()),
    onBlur: () => setRing(false),
    onKeyDownCapture: () => setRing(false),
  };
}

/**
 * A field for words: one line, or several. A boxed field answers the pointer by a step of its fill
 * and takes the focus ring inside its edge at once, so pressing it shows the ring rather than a
 * fill; a bare one leaves both to the row that holds it.
 */
export function TextField(props: SingleLine | Multiline) {
  return props.lines === undefined ? <LineField {...props} /> : <LinesField {...props} />;
}

function LinesField(props: Multiline) {
  const ring = useKeyboardRing();
  return (
    <textarea
      {...sharedOf(props, ring)}
      data-multiline=""
      rows={props.lines}
      onChange={(event) => props.onChange(event.target.value)}
    />
  );
}

function LineField({ ref, onEnter, ...props }: SingleLine) {
  const ring = useKeyboardRing();
  const enter =
    onEnter === undefined
      ? undefined
      : (event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          onEnter();
        };
  return (
    <input
      {...sharedOf(props, ring)}
      ref={ref}
      onChange={(event) => props.onChange(event.target.value)}
      onKeyDown={enter}
    />
  );
}
