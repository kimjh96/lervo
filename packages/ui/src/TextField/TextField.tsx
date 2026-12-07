import type { KeyboardEvent, Ref } from "react";

import styles from "./TextField.module.css";

interface Common {
  /**
   * `boxed`: a field on a sheet's glass, with the input's fill and a faint edge. `bare`: a field
   * that reads as one more line of what holds it until it takes the focus, such as a question's
   * "Other" words.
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

/** What both forms set on their element from the common props. */
const sharedOf = (props: Common) => ({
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
 * A field for words: one line, or several. It answers the pointer by a step of its fill and takes
 * the focus ring inside its edge at once, so pressing it shows the ring rather than a fill.
 */
export function TextField(props: SingleLine | Multiline) {
  return props.lines === undefined ? <LineField {...props} /> : <LinesField {...props} />;
}

function LinesField(props: Multiline) {
  return (
    <textarea
      {...sharedOf(props)}
      data-multiline=""
      rows={props.lines}
      onChange={(event) => props.onChange(event.target.value)}
    />
  );
}

function LineField({ ref, onEnter, ...props }: SingleLine) {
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
      {...sharedOf(props)}
      ref={ref}
      onChange={(event) => props.onChange(event.target.value)}
      onKeyDown={enter}
    />
  );
}
