import type { ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { insideWindow, MENU_GAP, MENU_MARGIN } from "./menu-place";
import styles from "./PopoverMenu.module.css";
import { scrollEdgesClass, useScrollEdges } from "./scroll-edges";

export interface Suggestion {
  readonly key: string;
  readonly text: string;
  readonly leading?: ReactNode;
  readonly detail?: string;
}

/** The element ID of a list's suggestion, for the field's active descendant. */
export function suggestionId(listId: string, index: number): string {
  return [listId, String(index)].join("-");
}

/**
 * Suggestions for what the person is typing, such as the agents an `@` can mention (Lervo ADE
 * rooms, "The ADE"). It hangs above the caret on the menu's glass and keeps the focus in the
 * field: the field's keys move the choice and choose, so typing narrows the list as it goes. It
 * rises as a menu does and sinks when it closes. Like a menu it stays in the window: its height
 * stops `space.8` short of the window's top, its rows scroll inside it with faded edges, and the
 * chosen row scrolls into view with half a row to spare.
 */
export function SuggestionList(props: {
  id: string;
  label: string;
  open: boolean;
  /** The caret's line, in window coordinates; the list's bottom sits just above it. */
  anchor: { readonly left: number; readonly top: number };
  /** The suggestions, in one list without headings (Mira, 2026-12-03). */
  items: readonly Suggestion[];
  /** The chosen suggestion's index. */
  active: number;
  onChoose: (suggestion: Suggestion) => void;
  onActive: (index: number) => void;
}) {
  const rows = useScrollEdges<HTMLDivElement>();
  const { id, active } = props;
  useEffect(() => {
    const list = rows.current;
    const row = document.getElementById(suggestionId(id, active));
    if (list === null || row === null) return;
    const spare = row.offsetHeight / 2;
    const start = row.offsetTop - list.offsetTop - spare;
    const end = row.offsetTop - list.offsetTop + row.offsetHeight + spare;
    if (start < list.scrollTop) list.scrollTo({ top: start });
    else if (end > list.scrollTop + list.clientHeight)
      list.scrollTo({ top: end - list.clientHeight });
  }, [rows, id, active]);
  // A list that closes stays until its sinking ends; under reduced motion it leaves at once.
  const [shown, setShown] = useState(props.open);
  if (props.open && !shown) setShown(true);
  if (!props.open && shown && matchMedia("(prefers-reduced-motion: reduce)").matches)
    setShown(false);
  // A closing list sinks where it was, with what it last showed: the field drops its query as it
  // closes, which would move the list to the window's corner and refill it with every agent.
  const [last, setLast] = useState({ anchor: props.anchor, items: props.items });
  if (props.open && (last.anchor !== props.anchor || last.items !== props.items))
    setLast({ anchor: props.anchor, items: props.items });
  // Held inside the window's sides as a menu is: measured before the frame is painted, so the list
  // never shows past the window's right edge and then moves.
  const list = useRef<HTMLDivElement>(null);
  const left = props.open ? props.anchor.left : last.anchor.left;
  useLayoutEffect(() => {
    const element = list.current;
    if (element === null) return;
    element.style.left = `${insideWindow(left, element.offsetWidth, window.innerWidth)}px`;
  });
  if (!shown) return null;
  const anchor = props.open ? props.anchor : last.anchor;
  const items = props.open ? props.items : last.items;
  return createPortal(
    <div
      ref={list}
      id={props.id}
      role="listbox"
      aria-label={props.label}
      className={styles.menu}
      data-above=""
      data-wide=""
      data-closing={props.open ? undefined : ""}
      style={{
        left: insideWindow(anchor.left, 0, window.innerWidth),
        bottom: window.innerHeight - anchor.top + MENU_GAP,
        maxHeight: Math.max(0, anchor.top - MENU_GAP - MENU_MARGIN),
      }}
      onAnimationEnd={() => {
        if (!props.open) setShown(false);
      }}
      // The field keeps the focus: a press on the list never takes it.
      onPointerDown={(event) => event.preventDefault()}
    >
      <div ref={rows} className={`${styles.rows} ${scrollEdgesClass}`}>
        {items.map((item, at) => {
          return (
            <div
              key={item.key}
              id={suggestionId(props.id, at)}
              role="option"
              tabIndex={-1}
              aria-selected={at === props.active}
              className={styles.item}
              data-active={at === props.active ? "" : undefined}
              onPointerEnter={() => props.onActive(at)}
              // The field keeps the focus and its keys choose; a pointer chooses on release.
              onPointerUp={() => props.onChoose(item)}
            >
              {/* motion: Fixed parts */}
              {item.leading === undefined ? null : (
                <span className={styles.leading}>{item.leading}</span>
              )}
              <span className={styles.texts}>
                <span>{item.text}</span>
                {/* motion: Fixed parts */}
                {item.detail === undefined ? null : (
                  <span className={styles.detail}>{item.detail}</span>
                )}
              </span>
            </div>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
