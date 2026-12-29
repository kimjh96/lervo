import { type ComponentProps, type RefObject, useEffect } from "react";

import { useFocusReturn } from "../focus";

/** An element no overlay is, for a popover that never takes the focus. */
const NO_SURFACE: RefObject<HTMLElement | null> = { current: null };

/**
 * The popover's surface for as long as it shows. A focusable one takes the focus as it opens and
 * gives it back as it closes. That happens here, in the component that renders the surface's
 * element: React runs the effects of what the surface holds before it attaches the surface's own
 * element, so they would find no element to focus.
 */
export function PopoverSurface(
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
