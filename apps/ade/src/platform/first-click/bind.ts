import {
  clickedSince,
  idleTrack,
  type PointerTrack,
  reachedPage,
  trackClick,
  trackPointer,
} from "./track";

/**
 * How long the page waits for the click to arrive by itself before it replays it: past a usual
 * press, so a click WebKit does complete is seen first.
 */
const REPLAY_AFTER_MS = 350;
/** How long a reversed click may still complete by itself before the page presses the control. */
const REVERSED_SETTLE_MS = 60;

/** What the first click reads and does in the page, so the binding is the same under test. */
export interface FirstClickPorts<Control> {
  /** Where the page's pointer events and clicks arrive. */
  readonly events: EventTarget;
  readonly now: () => number;
  readonly later: (run: () => void, afterMs: number) => void;
  /** Where a pointer event happened and the control it reached, if any. */
  readonly read: (event: Event) => { x: number; y: number; control: Control | null };
  /** The control at a place in the page, if any. */
  readonly controlAt: (x: number, y: number) => Control | null;
  readonly press: (control: Control, x: number, y: number) => void;
  /** Hears the shell's report of a click that activated the window; resolves to its unlisten. */
  readonly onActivated: (heard: (x: number, y: number) => void) => Promise<() => void>;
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
export function bindFirstClick<Control>(ports: FirstClickPorts<Control>): () => void {
  let track: PointerTrack<Control> = idleTrack;
  const capture = { capture: true };
  const clicked = () => {
    track = trackClick(track, ports.now());
  };
  const pointer = (kind: "down" | "up") => (event: Event) => {
    const at = ports.now();
    const { x, y, control: reached } = ports.read(event);
    const next = trackPointer(track, kind, x, y, at, reached);
    track = next.track;
    const control = next.reversed;
    if (control === null) return;
    ports.later(() => {
      if (!clickedSince(track, at)) ports.press(control, x, y);
    }, REVERSED_SETTLE_MS);
  };
  const down = pointer("down");
  const up = pointer("up");
  ports.events.addEventListener("click", clicked, capture);
  ports.events.addEventListener("pointerdown", down, capture);
  ports.events.addEventListener("pointerup", up, capture);
  let stop: (() => void) | undefined;
  let unbound = false;
  void ports
    .onActivated((x, y) => {
      const activatedAt = ports.now();
      ports.later(() => {
        if (reachedPage(track, activatedAt)) return;
        const control = ports.controlAt(x, y);
        if (control !== null) ports.press(control, x, y);
      }, REPLAY_AFTER_MS);
    })
    .then((unlisten) => {
      if (unbound) unlisten();
      else stop = unlisten;
    });
  return () => {
    unbound = true;
    ports.events.removeEventListener("click", clicked, capture);
    ports.events.removeEventListener("pointerdown", down, capture);
    ports.events.removeEventListener("pointerup", up, capture);
    stop?.();
  };
}
