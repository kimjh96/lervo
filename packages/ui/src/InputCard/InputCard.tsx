import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import { useFieldHeight } from "./field-height";
import { glassStyles } from "../glass";
import { focusFromKeyboard, watchFocusModality } from "../focus";
import { PaperClipIcon } from "../icons";
import styles from "./InputCard.module.css";
import { Presence } from "../Presence";

/** Ends a decorated field's copy, so a trailing new line keeps its height as in the field. */
const LAST_LINE = "\n";

/** How an input card lays out its field and its actions. */
export type InputCardLayout = "stacked" | "line";

/**
 * A card that holds a text field and its actions, such as the instruction card of the start
 * screen or the reply card of a conversation. `surface` says what it sits on: `input` on the
 * window, `floating` over content that shows through it blurred, as a floating card with no drawn
 * edge. `layout` puts the actions under the field (`stacked`), or keeps the field on one line with
 * its action at the end of its last line (`line`), growing only as the text wraps or breaks, as the
 * reply card does. The card draws the focus ring for its field only when the focus
 * came from the keyboard, until the first key (ADE patterns, "Focus is always visible"). While
 * files are dragged over the window, `dropHint` says that the card takes them: the card takes a
 * faint accent tint and the hint takes the place of what waits.
 */
export function InputCard(props: {
  surface: "input" | "floating";
  layout: InputCardLayout;
  onSubmit: () => void;
  /** Whether the focus is inside the card, as it enters and leaves. */
  onFocusWithin?: ((focused: boolean) => void) | undefined;
  /** What waits to go with the text, such as pasted images, on its own line above the field. */
  attachments?: ReactNode;
  dropHint?: string | undefined;
  children: ReactNode;
}) {
  const card = useRef<HTMLFormElement>(null);
  const ring = useKeyboardRing(card, props.onFocusWithin);
  const floating = props.surface === "floating";
  return (
    <form
      ref={card}
      className={floating ? `${glassStyles.card} ${styles.card}` : styles.card}
      data-surface={props.surface}
      // Glass, which a view never fades as a whole (ADE motion, "Changing views").
      data-glass={floating ? "card" : undefined}
      data-layout={props.layout}
      data-dropping={props.dropHint === undefined ? undefined : ""}
      data-keyboard-focus={ring ? "" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      {/* The tray and the drop hint open and close their space with their fade, and crossfade
          in place when one replaces the other (ADE motion, "Coming and going" and "Space"). */}
      <Presence
        dwell={false}
        contentKey={props.dropHint === undefined ? "attachments" : "drop"}
        className={styles.attachments}
      >
        {props.dropHint === undefined ? (
          (props.attachments ?? null)
        ) : (
          <span className={styles.dropHint}>
            <PaperClipIcon size="lg" />
            {props.dropHint}
          </span>
        )}
      </Presence>
      {props.children}
    </form>
  );
}

const isField = (target: EventTarget | null) => target instanceof HTMLTextAreaElement;

/**
 * Whether the card draws the ring for its field: when the field took the focus from the keyboard,
 * until the first key in it, after which the caret shows where the person writes. A press of the
 * pointer shows the caret alone (owner, 2026-12-05). The card is a form, not a control, so it
 * listens to keys and presses on its element (`pressCard`).
 */
function useKeyboardRing(
  card: RefObject<HTMLFormElement | null>,
  onFocusWithin: ((focused: boolean) => void) | undefined,
) {
  const [shown, setShown] = useState(false);
  const report = useRef(onFocusWithin);
  useEffect(() => {
    report.current = onFocusWithin;
  });
  useEffect(() => {
    watchFocusModality();
    const element = card.current;
    if (element === null) return;
    // Native focus events, as for keys and presses: a focus that an overlay gives back while React
    // commits, such as the image viewer closing (`useFocusReturn`), reaches no React handler, and
    // the reply card stayed on its line with the caret in its field (Orin, pli_dcf40d1d).
    const focusIn = (event: FocusEvent) => {
      if (isField(event.target)) setShown(focusFromKeyboard());
      if (!element.contains(event.relatedTarget as Node | null)) report.current?.(true);
    };
    const focusOut = (event: FocusEvent) => {
      if (isField(event.target)) setShown(false);
      if (!element.contains(event.relatedTarget as Node | null)) report.current?.(false);
    };
    const key = (event: Event) => {
      if (isField(event.target)) setShown(false);
    };
    // A field focused before the card listened, such as one focused as it mounts, counts too.
    if (element.contains(document.activeElement)) report.current?.(true);
    element.addEventListener("focusin", focusIn);
    element.addEventListener("focusout", focusOut);
    element.addEventListener("keydown", key);
    element.addEventListener("mousedown", pressCard);
    return () => {
      element.removeEventListener("focusin", focusIn);
      element.removeEventListener("focusout", focusOut);
      element.removeEventListener("keydown", key);
      element.removeEventListener("mousedown", pressCard);
    };
  }, [card]);
  return shown;
}

/**
 * A press on the card. Outside its controls, it puts the caret in the field, so the whole card,
 * such as the reply card resting on one line, takes the press as its field would. On a button while
 * the focus is in the card, it keeps the focus where it is: WebKit gives a pressed button no focus,
 * so the focus would leave the card on the press, the reply card would close to its line before
 * the release, and the click would land beside the moved button (Orin, pli_c8cb2628).
 */
function pressCard(event: MouseEvent) {
  const card = event.currentTarget;
  const target = event.target;
  if (!(card instanceof HTMLFormElement) || !(target instanceof Element)) return;
  const field = card.querySelector("textarea");
  if (field === null || field.disabled) return;
  if (target.closest("button") !== null) {
    if (card.contains(document.activeElement)) event.preventDefault();
    return;
  }
  if (target.closest("a, input, textarea, select, [role]") !== null) return;
  event.preventDefault();
  field.focus();
}

/**
 * The text field of an input card. Enter submits and Shift+Enter starts a new line, and an input
 * method's composition is respected. With `maxLines`, the field grows with its text up to that
 * many lines and then scrolls (`useFieldHeight`). The
 * placeholder is drawn over the empty field, so a change of its words crossfades in place; it shows
 * and hides with the text at once, as native fields do.
 */
export function InputField(props: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** `input` for an instruction, `body` for a reply. */
  size: "input" | "body";
  rows: number;
  maxLines?: number | undefined;
  disabled?: boolean | undefined;
  /** Shown and selectable, as words on their way, but not changed. */
  readOnly?: boolean | undefined;
  /** Escape outside an input method's composition, such as stopping the agent's turn. */
  onEscape?: (() => void) | undefined;
  /**
   * A key the caller handles before the field, such as one that moves through suggestions; it
   * answers whether it handled the key.
   */
  onKey?: ((event: KeyboardEvent<HTMLTextAreaElement>) => boolean) | undefined;
  /**
   * Draws the field's text behind it with parts set apart, such as mentions as pills. The field's
   * own text turns transparent above it, so only what this draws shows, and the caret and the
   * selection stay the field's.
   */
  decorate?: ((value: string) => ReactNode) | undefined;
  /** The suggestions the field offers as the person types, for assistive technology. */
  suggestions?: { id: string; expanded: boolean; activeId: string | undefined } | undefined;
  ref?: Ref<HTMLTextAreaElement> | undefined;
}) {
  const backdrop = useRef<HTMLSpanElement | null>(null);
  const { maxLines, value, rows } = props;
  const { fieldRef, boxRef } = useFieldHeight({ value, rows, maxLines });
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (props.onKey?.(event) === true) {
      event.preventDefault();
      return;
    }
    if (event.key === "Escape" && props.onEscape !== undefined) {
      event.preventDefault();
      props.onEscape();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    props.onSubmit();
  };
  const attach = (element: HTMLTextAreaElement | null) => {
    fieldRef.current = element;
    const { ref } = props;
    if (typeof ref === "function") ref(element);
    else if (ref !== null && ref !== undefined) ref.current = element;
  };
  return (
    <span ref={boxRef} className={styles.box}>
      <span className={styles.words}>
        {/* motion: Fixed parts */}
        {props.decorate === undefined ? null : (
          <span
            ref={backdrop}
            className={styles.backdrop}
            data-size={props.size}
            data-read-only={props.readOnly === true ? "" : undefined}
            aria-hidden="true"
          >
            {props.decorate(value)}
            {LAST_LINE}
          </span>
        )}
        <textarea
          ref={attach}
          className={styles.field}
          data-size={props.size}
          data-decorated={props.decorate === undefined ? undefined : ""}
          aria-label={props.label}
          aria-autocomplete={props.suggestions === undefined ? undefined : "list"}
          aria-controls={props.suggestions?.expanded === true ? props.suggestions.id : undefined}
          aria-activedescendant={props.suggestions?.activeId}
          placeholder={props.placeholder}
          disabled={props.disabled}
          readOnly={props.readOnly}
          rows={props.rows}
          value={value}
          onChange={(event) => props.onChange(event.target.value)}
          onScroll={(event) => {
            if (backdrop.current !== null)
              backdrop.current.scrollTop = event.currentTarget.scrollTop;
          }}
          onKeyDown={keyDown}
        />
        <span
          className={styles.placeholder}
          data-size={props.size}
          aria-hidden="true"
          hidden={value !== ""}
        >
          <Presence dwell={false} as="span" contentKey={props.placeholder}>
            {props.placeholder}
          </Presence>
        </span>
      </span>
    </span>
  );
}
