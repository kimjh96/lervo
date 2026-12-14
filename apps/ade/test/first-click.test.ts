import { describe, expect, it } from "vitest";

import {
  clickedSince,
  idleTrack,
  reachedPage,
  replayedClick,
  trackClick,
  trackPointer,
} from "../src/platform/first-click";

describe("the first click", () => {
  const button = { name: "button" };
  const toolLine = { name: "tool line" };

  it("treats a click near the activation as the same click, so it never presses twice", () => {
    expect(reachedPage(trackClick(idleTrack, 990), 1000)).toBe(true);
    expect(reachedPage(trackClick(idleTrack, 1120), 1000)).toBe(true);
    expect(reachedPage(idleTrack, 1000)).toBe(false);
    expect(reachedPage(trackClick(idleTrack, 300), 1000)).toBe(false);
  });

  it("does not replay an activation whose click reached the page only in part", () => {
    // A mention option chose on release and its list closed: no click followed, and the place the
    // shell reports now shows the row behind (Orin's scene for #1676, 2026-12-14).
    const released = trackPointer(idleTrack, "up", 200, 400, 1000, null).track;
    expect(reachedPage(released, 1010)).toBe(true);
    const pressedAfter = trackPointer(released, "down", 200, 400, 1012, toolLine).track;
    expect(reachedPage(pressedAfter, 1010)).toBe(true);
    expect(reachedPage(trackPointer(idleTrack, "down", 5, 5, 1000, button).track, 1300)).toBe(true);
    expect(reachedPage(released, 1500)).toBe(false);
  });

  it("presses a reversed click only when no click of its own followed", () => {
    const pressed = trackPointer(
      trackPointer(idleTrack, "up", 10, 10, 0, button).track,
      "down",
      10,
      10,
      14,
      button,
    );
    expect(pressed.reversed).toBe(button);
    expect(clickedSince(pressed.track, 14)).toBe(false);
    expect(clickedSince(trackClick(pressed.track, 30), 14)).toBe(true);
    expect(clickedSince(trackClick(idleTrack, 5), 14)).toBe(false);
  });

  it("finds a click whose release reached the page before its press, as the owner's did", () => {
    // Recorded on the owner's Mac: pointerup at (52.4, 771.5), then pointerdown 14 ms later.
    const up = trackPointer(idleTrack, "up", 52.4, 771.5, 8454, button);
    expect(up.reversed).toBeNull();
    const down = trackPointer(up.track, "down", 52.4, 771.5, 8468, button);
    expect(down.reversed).toBe(button);
  });

  it("presses nothing when the release and the press reach different controls", () => {
    // A mention option chooses on release and its list closes, so the press reaches the row behind.
    const picked = trackPointer(idleTrack, "up", 200, 400, 1000, null);
    expect(trackPointer(picked.track, "down", 200, 400, 1012, toolLine).reversed).toBeNull();
    const other = trackPointer(idleTrack, "up", 200, 400, 1000, button);
    expect(trackPointer(other.track, "down", 200, 400, 1012, toolLine).reversed).toBeNull();
    const empty = trackPointer(idleTrack, "up", 200, 400, 1000, null);
    expect(trackPointer(empty.track, "down", 200, 400, 1012, null).reversed).toBeNull();
  });

  it("finds a second reversed click right after the first, as the button is up between them", () => {
    const first = trackPointer(idleTrack, "up", 10, 10, 0, button);
    const done = trackPointer(first.track, "down", 10, 10, 14, button);
    expect(done.reversed).toBe(button);
    const second = trackPointer(done.track, "up", 10, 10, 900, button);
    expect(trackPointer(second.track, "down", 10, 10, 914, button).reversed).toBe(button);
  });

  it("leaves ordinary clicks, late presses, and far presses alone", () => {
    const pressed = trackPointer(idleTrack, "down", 10, 10, 0, button);
    expect(pressed.reversed).toBeNull();
    const released = trackPointer(pressed.track, "up", 10, 10, 80, button);
    expect(trackPointer(released.track, "down", 10, 10, 120, button).reversed).toBeNull();
    const unpaired = trackPointer(idleTrack, "up", 10, 10, 0, button).track;
    expect(trackPointer(unpaired, "down", 10, 10, 400, button).reversed).toBeNull();
    expect(trackPointer(unpaired, "down", 60, 10, 20, button).reversed).toBeNull();
  });

  it("replays a press as the pointer's click, never as a key's, which has a detail of 0", () => {
    expect(replayedClick(12, 34)).toMatchObject({
      detail: 1,
      clientX: 12,
      clientY: 34,
      bubbles: true,
    });
  });
});
