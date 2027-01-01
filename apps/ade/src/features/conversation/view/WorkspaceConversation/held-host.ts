import { useLayoutEffect, useMemo } from "react";

import { useViewArrives } from "@lervo/ui";

import { useSessionHost } from "../../../../ports";
import { HeldHost } from "../../model/held-host";

/**
 * The longest the conversation goes without what its session host says. Its fade ends the hold
 * long before; only a window that paints no frames, such as a covered one, never ends the fade.
 */
const HELD_AT_MOST_MS = 1_000;

/**
 * The session host as this conversation hears it: what it says while the conversation fades in
 * waits for the fade's end, and all of it then goes in at once, as an ordinary arrival does (ADE
 * motion, "Changing views"). The hold begins and ends before paint, in the commit that begins and
 * ends the fade. Under reduced motion no fade runs, so nothing waits.
 */
export function useHeldHost(): HeldHost {
  const host = useSessionHost();
  const held = useMemo(() => new HeldHost(host), [host]);
  const arrives = useViewArrives();
  useLayoutEffect(() => {
    if (!arrives) return;
    held.hold();
    const limit = setTimeout(() => held.release(), HELD_AT_MOST_MS);
    return () => {
      clearTimeout(limit);
      held.release();
    };
  }, [held, arrives]);
  return held;
}
