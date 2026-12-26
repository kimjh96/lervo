import {
  type ComponentProps,
  type FocusEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";

import { useDismiss } from "./dismiss";
import { useFocusReturn } from "../focus";
import { glassStyles } from "../glass";
import { useOpenerAway } from "../placement";
import styles from "./Popover.module.css";
import { type PopoverHang, usePopoverPlace } from "./popover-place";
import { Presence } from "../Presence";

/** A popover's state and place: whether it shows, where it hangs, and its surface's element. */
export interface PopoverHandle {
  readonly open: boolean;
  /** Hangs the popover from `opener`, rising from `from` when given, before it opens. */
  readonly hang: (opener: HTMLElement, from?: HTMLElement) => void;
  readonly at: { readonly top: number; readonly left: number } | null;
  readonly place: RefObject<HTMLDivElement | null>;
  readonly surface: RefObject<HTMLDivElement | null>;
}

/** A popover that shows while `open`, hung as `how` says (`usePopoverPlace`). */
export function usePopover(open: boolean, how?: PopoverHang): PopoverHandle {
  const surface = useRef<HTMLDivElement>(null);
  const { hang, at, place } = usePopoverPlace(open, surface, how);
  return { open, hang, at, place, surface };
}

/**
 * A small glass surface that hangs from what opened it, such as a mention's popover or the list
 * above the working line (ADE craft rules, 1): the floating tint over the overlay blur with a
 * menu's close shadow and no drawn edge. The window's body draws it, so nothing clips it and no
 * fading ancestor takes its blur, since WebKit draws no backdrop blur under an opacity that animates.
 * It hangs on its side of the opener inside the window, placed before its first frame, and rises
 * from 0.98 at the edge it hangs from as its glass rises from nothing and what it holds fades in;
 * it leaves by its glass where it was, the same motion played forward (ADE motion, principle
 * 13). Escape or a press outside the opener and the popover calls `onDismiss`, and Escape with the
 * focus inside gives it back to the opener (`useDismiss`). When the opener is
 * no longer there to hang from, because a scroll moved it, it went inert, or it left the page, the
 * popover calls `onAway` (`useOpenerAway`), so the list over the working line closes as the line
 * fades while the person reads back. A `focusable` popover, such as one holding a link, takes the
 * focus as it opens and gives it back to its opener as it closes (`useFocusReturn`).
 *
 * `className` sets only what the popover holds, its padding, width, and type. A list that scrolls is
 * a `PopoverScroll` inside it, since the glass reaches past the surface and would scroll too. The surface's
 * material is this component's alone (`scripts/check-surfaces.mjs`).
 */
export function Popover(props: {
  popover: PopoverHandle;
  opener: RefObject<HTMLElement | null>;
  onDismiss: () => void;
  /** The opener moved under a scroll, went inert, or left; closing never scrolls back to it. */
  onAway: () => void;
  id?: string | undefined;
  role?: "tooltip" | "dialog" | undefined;
  label?: string | undefined;
  /** Whether the popover takes the focus as it opens, as a dialog does. */
  focusable?: boolean | undefined;
  className?: string | undefined;
  onPointerEnter?: (() => void) | undefined;
  onPointerLeave?: (() => void) | undefined;
  onBlur?: ((event: FocusEvent<HTMLDivElement>) => void) | undefined;
  children: ReactNode;
}) {
  const { popover, opener } = props;
  const { open, at, place, surface } = popover;
  useDismiss(opener, surface, open, props.onDismiss);
  useOpenerAway(() => opener.current, open, props.onAway);
  // The portal comes with the first opening and stays, so the popover fades out where it was.
  if (at === null) return null;
  return createPortal(
    <div ref={place} className={styles.place} style={{ top: at.top, left: at.left }}>
      {/* motion: Overlays: command palette, menus, popovers */}
      <Presence arrival="rise">
        {open ? (
          <Surface
            surface={surface}
            focusable={props.focusable === true}
            id={props.id}
            role={props.role}
            aria-label={props.label}
            className={[glassStyles.menu, styles.surface, props.className]
              .filter(Boolean)
              .join(" ")}
            onPointerEnter={props.onPointerEnter}
            onPointerLeave={props.onPointerLeave}
            onBlur={props.onBlur}
          >
            {props.children}
          </Surface>
        ) : null}
      </Presence>
    </div>,
    document.body,
  );
}

/** An element no overlay is, for a popover that never takes the focus. */
const NO_SURFACE: RefObject<HTMLElement | null> = { current: null };

/**
 * The popover's surface for as long as it shows. A focusable one takes the focus as it opens and
 * gives it back as it closes. That happens here, in the component that renders the surface's
 * element: React runs the effects of what the surface holds before it attaches the surface's own
 * element, so they would find no element to focus.
 */
function Surface(
  props: {
    surface: RefObject<HTMLDivElement | null>;
    focusable: boolean;
  } & Omit<ComponentProps<"div">, "ref" | "tabIndex">,
) {
  const { surface, focusable, ...rest } = props;
  useFocusReturn(focusable ? surface : NO_SURFACE);
  useEffect(() => {
    if (focusable) surface.current?.focus();
  }, [focusable, surface]);
  return <div ref={surface} data-glass="menu" tabIndex={focusable ? -1 : undefined} {...rest} />;
}
