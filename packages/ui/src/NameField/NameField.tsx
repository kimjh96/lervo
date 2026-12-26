import { useEffect, useRef, useState } from "react";

/**
 * A name edited in place (ADE craft rules, 12), such as a conversation's title, an agent's name,
 * or a project's: it opens focused with the whole name selected, Return or leaving it keeps the
 * new name, and Escape keeps the old one. Runs of space become one and the ends are trimmed; an
 * unchanged or empty name changes nothing, and `onDone` receives null for it.
 *
 * It draws no look of its own: its place sets the type and fill through `className`. A field the
 * keyboard opened, `keyboard`, carries `data-keyboard-focus` until its first key, so its place
 * draws the ring only then; a press shows the fill and the caret (ADE patterns, "Focus is always
 * visible"; mockup ade-text-field).
 */
export function NameField(props: {
  name: string;
  label: string;
  className: string | undefined;
  maxLength?: number | undefined;
  keyboard?: boolean | undefined;
  /**
   * Receives the new name, or null, and whether the field ended because focus left it; Return and
   * Escape end it with the focus still in it, for its place to put back where the name shows.
   */
  onDone: (name: string | null, left: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [ring, setRing] = useState(props.keyboard === true);
  const finished = useRef(false);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const finish = (value: string | null, left: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const name = value?.replace(/\s+/gu, " ").trim() ?? "";
    props.onDone(name.length > 0 && name !== props.name ? name : null, left);
  };
  return (
    <input
      ref={input}
      className={props.className}
      aria-label={props.label}
      defaultValue={props.name}
      maxLength={props.maxLength}
      spellCheck={false}
      data-keyboard-focus={ring ? "" : undefined}
      onBlur={(event) => finish(event.currentTarget.value, true)}
      onKeyDown={(event) => {
        setRing(false);
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          // Return ends the field and does nothing more: a name its place focuses again would
          // otherwise take the same key as a press and open it again.
          event.preventDefault();
          finish(event.currentTarget.value, false);
        } else if (event.key === "Escape") finish(null, false);
      }}
    />
  );
}
