import { isCommandKey } from "../../../../platform/keyboard";
import { hasRoom } from "./wheel-taker";

/** A field, whose own text or choice the keys move in. */
const FIELD = "input, textarea, select, [contenteditable]";

/** What the browser presses by Space itself, which no handler of the page tells. */
const PRESSED = "button, summary";

/** A key that scrolls a list, told as the wheel that turns it the same way. */
type KeyTurn = Pick<WheelEvent, "deltaX" | "deltaY">;

/**
 * Which way a key turns `list`, or null for one that does not scroll it. The browser scrolls by it
 * itself, and the page hears the key before that. Ask it once the page's own handlers have run: a
 * key one of them took scrolls nothing.
 *
 * WebKit gives a key to the block around the focus that is taller than it shows, also where that
 * block has no room left to go. Only Space, Home, and End go on to the list from there.
 */
export function turnOfKey(event: KeyboardEvent, list: Element): KeyTurn | null {
  const { target, key } = event;
  if (event.defaultPrevented || !(target instanceof Element) || !list.contains(target)) return null;
  if (target.matches(FIELD)) return null;
  if (key === " " && target.matches(PRESSED)) return null;
  const down = turnsDown(event);
  if (down === null) return null;
  const deltaY = down ? 1 : -1;
  const goesOn = key === " " || key === "Home" || key === "End";
  return blockTakes(target, list, goesOn ? deltaY : null) ? null : { deltaX: 0, deltaY };
}

function turnsDown(event: KeyboardEvent): boolean | null {
  const { key, shiftKey, metaKey, ctrlKey, altKey } = event;
  if (isCommandKey(event, "arrowup")) return false;
  if (isCommandKey(event, "arrowdown")) return true;
  if (metaKey || ctrlKey) return null;
  if (key === " ") return !shiftKey;
  // With Shift the others move the end of a selection.
  if (shiftKey) return null;
  if (key === "ArrowUp" || key === "PageUp") return false;
  if (key === "ArrowDown" || key === "PageDown") return true;
  if (altKey) return null;
  if (key === "Home") return false;
  return key === "End" ? true : null;
}

/**
 * Whether a block from `target` out to `list` keeps the key: one with room to go by `delta`, or,
 * with no `delta`, any that is taller than it shows.
 */
function blockTakes(target: Element, list: Element, delta: number | null): boolean {
  for (let at: Element | null = target; at !== null && at !== list; at = at.parentElement) {
    const end = at.scrollHeight - at.clientHeight;
    if (end <= 0) continue;
    const { overflowY } = getComputedStyle(at);
    // Anywhere in it, a block taller than it shows has room one way or the other.
    if (hasRoom(delta ?? 1, overflowY, delta === null ? 0 : at.scrollTop, end)) return true;
  }
  return false;
}
