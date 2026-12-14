/** How close a click the page saw must be to the activation to be the same click. */
const SAME_CLICK_MS = 400;
/** How soon a press must follow an unpaired release, and how near, to be its reversed click. */
const REVERSED_WITHIN_MS = 150;
const REVERSED_WITHIN_PX = 8;

/** The pointer's state, as far as the page saw it, with the control each part of a click hit. */
export interface PointerTrack<Control> {
  readonly pressed: boolean;
  /** When the last `click` reached the page. */
  readonly clickedAt: number;
  /** When the last part of a click reached the page: its press, its release, or the click. */
  readonly seenAt: number;
  /** A release that came without a press before it: the first half of a reversed click. */
  readonly unpairedUp: {
    readonly x: number;
    readonly y: number;
    readonly at: number;
    readonly control: Control | null;
  } | null;
}

export const idleTrack: PointerTrack<never> = {
  pressed: false,
  clickedAt: Number.NEGATIVE_INFINITY,
  seenAt: Number.NEGATIVE_INFINITY,
  unpairedUp: null,
};

/** Notes a `click` that reached the page by itself. */
export function trackClick<Control>(
  track: PointerTrack<Control>,
  at: number,
): PointerTrack<Control> {
  return { ...track, clickedAt: at, seenAt: at };
}

/**
 * Whether the click that activated the window at `activatedAt` reached the page, so the shell's
 * report of it is not replayed. A click the page saw even half of counts: its release may already
 * have acted, as a list's option chooses on release and closes, and the place then shows what was
 * behind it (pli_40e9f395).
 */
export function reachedPage<Control>(track: PointerTrack<Control>, activatedAt: number): boolean {
  return Math.abs(track.seenAt - activatedAt) <= SAME_CLICK_MS;
}

/** Whether a `click` reached the page at or after `since`, so the browser completed it itself. */
export function clickedSince<Control>(track: PointerTrack<Control>, since: number): boolean {
  return track.clickedAt >= since;
}

/**
 * Follows the pointer and finds a reversed click: right after the window becomes active, WebKit
 * can hand the page a click's release before its press, which no browser completes as a click.
 * Returns the control to press, the one both halves hit, as a browser completes a click only on
 * what its press and release share. A release can act by itself, as a list's option chooses on
 * release and closes, and the press after it then reaches what was behind it, a different control
 * or none, so nothing is pressed (pli_40e9f395).
 */
export function trackPointer<Control>(
  track: PointerTrack<Control>,
  kind: "down" | "up",
  x: number,
  y: number,
  at: number,
  control: Control | null,
): { track: PointerTrack<Control>; reversed: Control | null } {
  if (kind === "up")
    return {
      track: {
        ...track,
        pressed: false,
        seenAt: at,
        unpairedUp: track.pressed ? null : { x, y, at, control },
      },
      reversed: null,
    };
  const up = track.unpairedUp;
  const paired =
    up !== null &&
    at - up.at <= REVERSED_WITHIN_MS &&
    Math.hypot(x - up.x, y - up.y) <= REVERSED_WITHIN_PX;
  // A press that completes a reversed click ends it: the button is already up, so the next
  // release starts a click of its own rather than pairing with this press.
  return {
    track: { ...track, pressed: !paired, seenAt: at, unpairedUp: null },
    reversed: paired && control !== null && up.control === control ? control : null,
  };
}
