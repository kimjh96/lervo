import { listen } from "@tauri-apps/api/event";

import type { FirstClickPorts } from "./bind";

/** The shell's event for a click that brought the window forward (`src-tauri/src/window.rs`). */
const ACTIVATED_BY_CLICK = "lervo:activated-by-click";
const CONTROLS =
  "button, a[href], [role='button'], input, textarea, select, [tabindex]:not([tabindex='-1'])";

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
function press(control: HTMLElement, x: number, y: number): void {
  if (!control.isConnected || control.matches(":disabled")) return;
  if (control.matches("input, textarea, select")) control.focus();
  else control.dispatchEvent(new MouseEvent("click", { ...replayedClick(x, y), view: window }));
}

/** The window, its clock and timers, its controls, and the shell's activation report. */
export function pagePorts(): FirstClickPorts<HTMLElement> {
  return {
    events: window,
    now: () => performance.now(),
    later: (run, afterMs) => {
      setTimeout(run, afterMs);
    },
    read: (event) => {
      const { clientX: x, clientY: y, target } = event as PointerEvent;
      return { x, y, control: controlOf(target) };
    },
    controlAt: (x, y) => controlOf(document.elementFromPoint(x, y)),
    press,
    onActivated: (heard) =>
      listen<{ x: number; y: number }>(ACTIVATED_BY_CLICK, ({ payload }) => {
        heard(payload.x, payload.y);
      }),
  };
}
