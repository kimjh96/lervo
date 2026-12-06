import {
  type ComponentProps,
  type FocusEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { createPortal } from "react-dom";

import { useDismiss } from "./dismiss";
import { useFocusReturn } from "./focus-return";
import styles from "./Popover.module.css";
import { type PopoverHang, usePopoverPlace } from "./popover-place";
import { Presence } from "./Presence";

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
 * from 0.98 at the edge it hangs from with its glass whole while what it holds fades in; it leaves
 * by its glass where it was (ADE motion, principle 13). Escape or a press outside the opener and
 * the popover calls `onDismiss`, and a scroll calls `onScrollAway`, since the opener moved. A
 * `focusable` popover, such as one holding a link, takes the focus as it opens and gives it back
 * to its opener as it closes (`useFocusReturn`).
 *
 * `className` sets only what the popover holds, its padding, width, and type; the surface's
 * material is this component's alone (`scripts/check-surfaces.mjs`).
 */
export function Popover(props: {
  popover: PopoverHandle;
  opener: RefObject<HTMLElement | null>;
  onDismiss: () => void;
  onScrollAway?: (() => void) | undefined;
  /** The most the popover may be wide, such as its opener's width. */
  maxWidth?: number | undefined;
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
  const places = useMemo(() => [opener, surface], [opener, surface]);
  useDismiss(places, open, props.onDismiss);
  const scrollAway = useRef(props.onScrollAway);
  useEffect(() => {
    scrollAway.current = props.onScrollAway;
  });
  const closesOnScroll = props.onScrollAway !== undefined;
  useEffect(() => {
    if (!open || !closesOnScroll) return;
    const onScroll = () => scrollAway.current?.();
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", onScroll, { capture: true });
  }, [open, closesOnScroll]);
  // The portal comes with the first opening and stays, so the popover fades out where it was.
  if (at === null) return null;
  return createPortal(
    <div
      ref={place}
      className={styles.place}
      style={{ top: at.top, left: at.left, maxWidth: props.maxWidth }}
    >
      {/* motion: Overlays: command palette, menus, popovers */}
      <Presence arrival="rise">
        {open ? (
          <Surface
            surface={surface}
            focusable={props.focusable === true}
            id={props.id}
            role={props.role}
            aria-label={props.label}
            className={[styles.surface, props.className].filter(Boolean).join(" ")}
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
  return <div ref={surface} tabIndex={focusable ? -1 : undefined} {...rest} />;
}
