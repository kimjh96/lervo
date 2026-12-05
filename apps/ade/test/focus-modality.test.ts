import { afterEach, describe, expect, it } from "vitest";

import {
  focusFromKeyboard,
  resetFocusModality,
  watchFocusModality,
} from "../src/ui/focus-modality";

/** A window's document that dispatches what the test sends, as capture listeners take it. */
function documentLike() {
  const listeners = new Map<string, () => void>();
  return {
    addEventListener: (type: string, listener: () => void) => void listeners.set(type, listener),
    send: (type: "keydown" | "pointerdown") => listeners.get(type)?.(),
  };
}

describe("how the focus came", () => {
  afterEach(resetFocusModality);

  it("counts the window's first focus, before any input, as the pointer's", () => {
    watchFocusModality(documentLike());
    expect(focusFromKeyboard()).toBe(false);
  });

  it("follows the latest key or press, so only a key's focus rings the field", () => {
    const target = documentLike();
    watchFocusModality(target);
    target.send("keydown");
    expect(focusFromKeyboard()).toBe(true);
    target.send("pointerdown");
    expect(focusFromKeyboard()).toBe(false);
    target.send("keydown");
    expect(focusFromKeyboard()).toBe(true);
  });

  it("watches the window once however many cards ask", () => {
    const first = documentLike();
    const second = documentLike();
    watchFocusModality(first);
    watchFocusModality(second);
    second.send("keydown");
    expect(focusFromKeyboard()).toBe(false);
    first.send("keydown");
    expect(focusFromKeyboard()).toBe(true);
  });
});
