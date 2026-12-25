import {
  Fragment,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { useFocusReturn } from "../focus";
import { glassStyles } from "../glass";
import { CheckIcon } from "../icons";
import { overlayStyles, useOverlayClosing } from "../Overlay";
import {
  keepInView,
  type MenuAnchor,
  menuOrigin,
  menuPlacement,
  useOpenerAway,
} from "../placement";
import styles from "./PopoverMenu.module.css";
import { scrollEdgesClass, useScrollEdges } from "../scroll";

/**
 * The menu's classes, for the list of suggestions that hangs from a caret on the same glass
 * (`SuggestionList`), so both read as one kind of menu.
 */
export { styles as menuStyles };

export interface PopoverMenuItem {
  readonly text: string;
  /** What leads the item, such as an agent's mark. */
  readonly leading?: ReactNode;
  /** One quiet line under the item's text, such as what a role does. */
  readonly detail?: string;
  /** The item's shortcut or a short note as text, such as `⌘O`, shown at its end. */
  readonly shortcut?: string;
  /** In a menu of choices that toggle, whether this one is chosen; it shows a check. */
  readonly checked?: boolean;
  readonly run: () => void;
}

/** A caption over a group of items, such as "On the team"; it scrolls with the rows. */
export interface PopoverMenuHeading {
  readonly heading: string;
}

export type PopoverMenuEntry = PopoverMenuItem | PopoverMenuHeading;

const isItem = (entry: PopoverMenuEntry): entry is PopoverMenuItem => !("heading" in entry);

/** The items in their groups: those before any caption, then each caption's items. */
function groupsOf(
  entries: readonly PopoverMenuEntry[],
): { heading: string | null; items: PopoverMenuItem[] }[] {
  const groups: { heading: string | null; items: PopoverMenuItem[] }[] = [];
  for (const entry of entries) {
    if (!isItem(entry)) groups.push({ heading: entry.heading, items: [] });
    else if (groups.length === 0) groups.push({ heading: null, items: [entry] });
    else groups.at(-1)?.items.push(entry);
  }
  return groups;
}

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A menu the interface draws, directly below the control that opened it and as wide as it (ADE
 * motion, "Overlays: command palette, menus, popovers"). Its opening and closing motion stay
 * visible, where the system menu freezes the window for a moment after it closes. Up and Down
 * move between items, Home and End go to the first and last, Return chooses, and Escape or a click
 * outside closes it, as does its control moving under a scroll, going inert, or leaving
 * (`useOpenerAway`): a menu never hangs from where its control was. As in a macOS menu, no item is
 * chosen until the pointer or a key chooses one, except that a menu a key opened starts on its
 * first item. The menu keeps the focus and names its chosen item as its active descendant, so a
 * screen reader reads the item the keys move to, and focus returns to the control that opened it
 * when it closes.
 *
 * It stays in the window (`menuPlacement`): its height stops `space.8` short of the window's edge
 * and its rows scroll inside it, the edge that hides rows fading them; it opens above its control
 * only when fewer than three rows fit below. A key that moves to a row scrolls it into view with
 * half a row to spare, so the next row shows under the fade.
 */
export function PopoverMenu(props: {
  /** The control that opened the menu; the menu hangs from its bounds as it opens. */
  control: Element;
  label: string;
  /** The items, with captions over their groups. */
  items: readonly PopoverMenuEntry[];
  /** Whether a key opened the menu, so its first item starts chosen. */
  openedByKey?: boolean;
  /** A wider menu, for items that carry a line of detail. */
  wide?: boolean;
  /** A menu of choices that toggle stays open as each is chosen, until Escape or a click outside. */
  multiple?: boolean;
  onClose: () => void;
}) {
  const [closing, setClosing] = useState(false);
  const [active, setActive] = useState(props.openedByKey === true ? 0 : -1);
  const items = props.items.filter(isItem);
  const rows = useScrollEdges<HTMLDivElement>();
  // Measured once: the menu closes rather than follows when its control moves.
  const [anchor] = useState<MenuAnchor>(() => props.control.getBoundingClientRect());
  const menu = useMenuPlace(rows, anchor);
  // Only a key scrolls the chosen row into view; the pointer chooses what it already shows.
  const byKey = useRef(props.openedByKey === true);
  const menuId = useId();
  const itemId = (index: number) => `${menuId}-${String(index)}`;
  useFocusReturn(menu);
  const { onClose } = props;
  const closed = useOverlayClosing(closing, onClose);
  const close = (then?: () => void) => {
    then?.();
    if (reducedMotion()) onClose();
    else setClosing(true);
  };
  const choose = (item: PopoverMenuItem | undefined) => {
    if (item === undefined) return;
    if (props.multiple === true) item.run();
    else close(item.run);
  };
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  useOpenerAway(
    () => props.control,
    !closing,
    () => closeRef.current(),
  );

  useEffect(() => {
    const list = rows.current;
    const row = active < 0 ? null : document.getElementById(itemId(active));
    if (byKey.current && list !== null && row !== null) keepInView(list, row);
  });

  useEffect(() => {
    menu.current?.focus();
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) closeRef.current();
    };
    window.addEventListener("pointerdown", outside);
    return () => window.removeEventListener("pointerdown", outside);
  }, [menu]);

  return createPortal(
    <div
      ref={menu}
      role="menu"
      aria-label={props.label}
      aria-activedescendant={active >= 0 ? itemId(active) : undefined}
      tabIndex={-1}
      className={`${glassStyles.menu} ${styles.menu} ${overlayStyles.glass}`}
      data-glass="menu"
      data-closing={closing ? "" : undefined}
      data-wide={props.wide === true ? "" : undefined}
      style={{ width: anchor.width }}
      // Only the menu's own closing ends it: an item's fade that ends meanwhile, as when the menu
      // closes while it still opens, bubbles here too and cut the closing short.
      onAnimationEnd={closed.onAnimationEnd}
      onPointerLeave={() => setActive(-1)}
      onKeyDown={(event) => {
        const count = items.length;
        const move = (to: (index: number) => number) => {
          byKey.current = true;
          setActive(to);
        };
        if (event.key === "ArrowDown") move((index) => (index + 1) % count);
        else if (event.key === "ArrowUp") move((index) => (index < 0 ? count : index) - 1);
        else if (event.key === "Home") move(() => 0);
        else if (event.key === "End") move(() => count - 1);
        else if (event.key === "Enter") choose(items[active]);
        else if (event.key === "Escape") close();
        else return;
        event.preventDefault();
      }}
    >
      <div ref={rows} className={`${styles.rows} ${overlayStyles.content} ${scrollEdgesClass}`}>
        {groupsOf(props.items).map((group) => {
          const rows = group.items.map((entry) => (
            <MenuRow
              key={entry.text}
              item={entry}
              id={itemId(items.indexOf(entry))}
              active={items.indexOf(entry) === active}
              multiple={props.multiple === true}
              onPoint={() => {
                byKey.current = false;
                setActive(items.indexOf(entry));
              }}
              onChoose={() => choose(entry)}
            />
          ));
          // A group under a caption is one group to a screen reader, named by its caption.
          return group.heading === null ? (
            <Fragment key="ungrouped">{rows}</Fragment>
          ) : (
            <div
              key={`group ${group.heading}`}
              role="group"
              aria-label={group.heading}
              className={styles.group}
            >
              <span className={styles.heading} aria-hidden="true">
                {group.heading}
              </span>
              {rows}
            </div>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}

/** One item of the menu. */
function MenuRow(props: {
  item: PopoverMenuItem;
  id: string;
  active: boolean;
  multiple: boolean;
  onPoint: () => void;
  onChoose: () => void;
}) {
  const { item } = props;
  return (
    <button
      id={props.id}
      type="button"
      role={props.multiple ? "menuitemcheckbox" : "menuitem"}
      aria-checked={props.multiple ? item.checked === true : undefined}
      tabIndex={-1}
      className={styles.item}
      data-active={props.active ? "" : undefined}
      onPointerEnter={props.onPoint}
      onClick={props.onChoose}
    >
      {/* motion: Fixed parts */}
      {item.leading === undefined ? null : <span className={styles.leading}>{item.leading}</span>}
      {/* motion: Fixed parts */}
      {item.detail === undefined ? (
        <span>{item.text}</span>
      ) : (
        <span className={styles.texts}>
          <span>{item.text}</span>
          <span className={styles.detail}>{item.detail}</span>
        </span>
      )}
      {/* motion: Fixed parts */}
      {item.shortcut === undefined ? null : (
        <span className={styles.shortcut}>{item.shortcut}</span>
      )}
      {/* motion: Fixed parts */}
      {props.multiple ? (
        <span className={styles.check} data-checked={item.checked === true ? "" : undefined}>
          <CheckIcon size="sm" />
        </span>
      ) : null}
    </button>
  );
}

/**
 * The menu's element, placed before the first paint from its own laid-out size, so it never shows
 * in one place and then moves (`menuPlacement`). A menu that hangs above its control is marked
 * `data-above`, which scales it from its bottom edge.
 */
function useMenuPlace(
  rows: RefObject<HTMLDivElement | null>,
  anchor: MenuAnchor,
): RefObject<HTMLDivElement | null> {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = menu.current;
    const list = rows.current;
    if (element === null || list === null) return;
    const row = element.querySelector<HTMLElement>('[role^="menuitem"]');
    const placed = menuPlacement(
      anchor,
      {
        width: element.offsetWidth,
        // Its whole height: every row, and the menu's own padding and edge around them.
        height: list.scrollHeight + element.offsetHeight - list.clientHeight,
        rowHeight: row?.offsetHeight ?? 0,
      },
      { width: window.innerWidth, height: window.innerHeight },
    );
    element.style.top = `${placed.top}px`;
    element.style.left = `${placed.left}px`;
    element.style.maxHeight = `${placed.maxHeight}px`;
    element.toggleAttribute("data-above", placed.above);
    element.style.transformOrigin = menuOrigin(anchor, placed);
  }, [rows, anchor]);
  return menu;
}
