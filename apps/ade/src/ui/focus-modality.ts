/**
 * How the person last reached into the window: by a key or by the pointer. A text field matches
 * `:focus-visible` on every press, so an input card asks this instead when its field takes the
 * focus, and draws the ring only for focus that came from the keyboard (ADE patterns, "Focus is
 * always visible"). The window's first focus, before any input, counts as the pointer's.
 */
let keyboard = false;
let watching = false;

/** Starts following the window's input; later calls do nothing. */
export function watchFocusModality(target: Pick<Document, "addEventListener"> = document): void {
  if (watching) return;
  watching = true;
  // Capture, so a handler that stops a key or a press never hides it from the record.
  target.addEventListener("keydown", () => (keyboard = true), true);
  target.addEventListener("pointerdown", () => (keyboard = false), true);
}

/** Whether the focus that moves now came from the keyboard. */
export function focusFromKeyboard(): boolean {
  return keyboard;
}

/** Forgets the record, so a test can watch a new target; listeners added before stay. */
export function resetFocusModality(): void {
  keyboard = false;
  watching = false;
}
