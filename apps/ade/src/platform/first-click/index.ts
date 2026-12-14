import { listen } from "@tauri-apps/api/event";

/** The shell's event for a click that brought the window forward (`src-tauri/src/window.rs`). */
const ACTIVATED_BY_CLICK = "lervo:activated-by-click";
/**
 * How long the page waits for the click to arrive by itself before it replays it: past a usual
 * press, so a click WebKit does complete is seen first.
 */
const REPLAY_AFTER_MS = 350;
/** How close a click the page saw must be to the activation to be the same click. */
const SAME_CLICK_MS = 400;
/** How soon a press must follow an unpaired release, and how near, to be its reversed click. */
const REVERSED_WITHIN_MS = 150;
const REVERSED_WITHIN_PX = 8;
/** How long a reversed click may still complete by itself before the page presses the control. */
const REVERSED_SETTLE_MS = 60;
const CONTROLS =
  "button, a[href], [role='button'], input, textarea, select, [tabindex]:not([tabindex='-1'])";

/**
 * Whether a click the page saw part of at `seenAt` (its press, its release, or the click) is the
 * one that activated the window. A click the page saw even half of is never replayed from its
 * place: its release may already have acted, as a list's option chooses on release and closes,
 * and the place then shows what was behind it (pli_40e9f395).
 */
export function reachedPage(activatedAt: number, seenAt: number): boolean {
  return Math.abs(seenAt - activatedAt) <= SAME_CLICK_MS;
}

/** The pointer's state, as far as the page saw it, with the control each part of a click hit. */
export interface PointerTrack<Control> {
  readonly pressed: boolean;
  /** A release that came without a press before it: the first half of a reversed click. */
  readonly unpairedUp: {
    readonly x: number;
    readonly y: number;
    readonly at: number;
    readonly control: Control | null;
  } | null;
}

export const idleTrack: PointerTrack<never> = { pressed: false, unpairedUp: null };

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
      track: { pressed: false, unpairedUp: track.pressed ? null : { x, y, at, control } },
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
    track: { pressed: !paired, unpairedUp: null },
    reversed: paired && control !== null && up.control === control ? control : null,
  };
}

/**
 * The click the page replays for the pointer's press: a click of one press at the place, as the
 * pointer's own would be. `element.click()` makes one with `detail` 0, which is how a key's click
 * reads, so a replayed first click opened a title field with its keyboard ring and a menu as if by
 * key (Orin, 2026-12-06).
 */
export function replayedClick(x: number, y: number): MouseEventInit {
  return { bubbles: true, cancelable: true, composed: true, detail: 1, clientX: x, clientY: y };
}

/** The control an event or a place in the page reaches, if any. */
function controlOf(target: EventTarget | Element | null | undefined): HTMLElement | null {
  const control = target instanceof Element ? target.closest(CONTROLS) : null;
  return control instanceof HTMLElement ? control : null;
}

/** Presses a control as the pointer's click at a place, or focuses it when it is a field. */
function press(control: HTMLElement | null, x: number, y: number): void {
  if (control === null || !control.isConnected || control.matches(":disabled")) return;
  if (control.matches("input, textarea, select")) control.focus();
  else control.dispatchEvent(new MouseEvent("click", { ...replayedClick(x, y), view: window }));
}

/**
 * Makes the first click act (ADE design patterns, "The first click acts"). A click that brings the
 * window forward reaches the page in one of two broken shapes, and the page completes it, unless a
 * real `click` arrives first:
 *
 * - none of it reaches the page, and the shell reports where the click activated the window;
 * - its release reaches the page before its press, so no `click` follows, and the page presses
 *   the control both halves reached, if they reached the same one.
 *
 * A click on empty space or the title bar presses nothing. Returns the unbind function.
 */
export function bindFirstClick(): () => void {
  let clickAt = Number.NEGATIVE_INFINITY;
  let pointerAt = Number.NEGATIVE_INFINITY;
  let track: PointerTrack<HTMLElement> = idleTrack;
  const clicked = () => {
    clickAt = performance.now();
  };
  const pointer = (kind: "down" | "up") => (event: PointerEvent) => {
    const at = performance.now();
    pointerAt = at;
    const { clientX: x, clientY: y } = event;
    const next = trackPointer(track, kind, x, y, at, controlOf(event.target));
    track = next.track;
    const control = next.reversed;
    if (control === null) return;
    setTimeout(() => {
      if (clickAt < at) press(control, x, y);
    }, REVERSED_SETTLE_MS);
  };
  const down = pointer("down");
  const up = pointer("up");
  window.addEventListener("click", clicked, true);
  window.addEventListener("pointerdown", down, true);
  window.addEventListener("pointerup", up, true);
  let stop: (() => void) | undefined;
  let unbound = false;
  void listen<{ x: number; y: number }>(ACTIVATED_BY_CLICK, ({ payload }) => {
    const activatedAt = performance.now();
    setTimeout(() => {
      if (!reachedPage(activatedAt, Math.max(clickAt, pointerAt)))
        press(controlOf(document.elementFromPoint(payload.x, payload.y)), payload.x, payload.y);
    }, REPLAY_AFTER_MS);
  }).then((unlisten) => {
    if (unbound) unlisten();
    else stop = unlisten;
  });
  return () => {
    unbound = true;
    window.removeEventListener("click", clicked, true);
    window.removeEventListener("pointerdown", down, true);
    window.removeEventListener("pointerup", up, true);
    stop?.();
  };
}
