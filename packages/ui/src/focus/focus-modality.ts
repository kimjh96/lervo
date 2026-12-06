/**
 * Whether the focus moving now was moved by the keyboard: the person's last input was Tab or
 * Option-Tab, the keys that move the focus. A text field matches `:focus-visible` on every
 * press, so an input card asks this instead when its field takes the focus, and draws the ring
 * only for focus the keyboard moved (ADE patterns, "Focus is always visible"). Focus the app
 * moves by itself counts as a press, even right after a key: a shortcut such as `⌘N` that opens
 * the start screen and focuses its field shows the caret and no ring (New work mockup v6). The
 * window's first focus, before any input, counts as the pointer's.
 */
let keyboard = false;
let watching = false;

/** Starts following the window's input; later calls do nothing. */
export function watchFocusModality(target: Pick<Document, "addEventListener"> = document): void {
  if (watching) return;
  watching = true;
  // Capture, so a handler that stops a key or a press never hides it from the record.
  target.addEventListener(
    "keydown",
    (event) => {
      // Option-Tab moves the focus too: WebKit on macOS reaches every control with it.
      const { key, metaKey, ctrlKey } = event as KeyboardEvent;
      keyboard = key === "Tab" && !metaKey && !ctrlKey;
    },
    true,
  );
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
