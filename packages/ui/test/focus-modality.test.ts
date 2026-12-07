import { afterEach, describe, expect, it } from "vitest";

import {
  focusFromKeyboard,
  resetFocusModality,
  watchFocusModality,
} from "../src/focus/focus-modality";

/** A window's document that dispatches what the test sends, as capture listeners take it. */
function documentLike() {
  const listeners = new Map<string, (event: object) => void>();
  return {
    addEventListener: (type: string, listener: (event: object) => void) =>
      void listeners.set(type, listener),
    send: (type: "keydown" | "pointerdown", event: object = { key: "Tab" }) =>
      listeners.get(type)?.(event),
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

  it("counts only Tab and Option-Tab as the keyboard moving the focus, so a shortcut's focus draws no ring", () => {
    const target = documentLike();
    watchFocusModality(target);
    target.send("keydown", { key: "Tab", shiftKey: true });
    expect(focusFromKeyboard()).toBe(true);
    target.send("keydown", { key: "n", metaKey: true });
    expect(focusFromKeyboard()).toBe(false);
    target.send("keydown", { key: "Tab", altKey: true });
    expect(focusFromKeyboard()).toBe(true);
    target.send("keydown", { key: "Tab", metaKey: true });
    expect(focusFromKeyboard()).toBe(false);
    target.send("keydown", { key: "a" });
    expect(focusFromKeyboard()).toBe(false);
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
