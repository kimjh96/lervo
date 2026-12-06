// What a Presence place shows as its content changes (ADE motion, "The six motion rules", 1 to 3).
import { describe, expect, it } from "vitest";

import {
  dwelt,
  initialPresence,
  left,
  type PresenceState,
  returned,
  shownLayer,
  want,
  whole,
} from "../src/Presence/presence-layers";

const content = (key: string) => ({ key, node: key });
/** The layers as `key+` for the shown one, `key-` for a leaving one, and `key~` while it waits. */
const layersOf = (state: PresenceState) =>
  state.layers
    .map((layer) =>
      layer.leaving !== false
        ? `${layer.key}-`
        : layer.delayed && state.layers.some((other) => other.leaving !== false)
          ? `${layer.key}~`
          : `${layer.key}+`,
    )
    .join(" ");
const settled = (key: string) => initialPresence(content(key), false);
const wholeNow = (state: PresenceState) => whole(state, shownLayer(state)!.id);

describe("a Presence place", () => {
  it("lets the old content leave before the new arrives (rule 3)", () => {
    const state = want(settled("Saving"), content("Saved"), false);
    expect(layersOf(state)).toBe("Saving- Saved~");
    expect(state.layers[0]?.leaving).toBe("replaced");
    const gone = left(state, state.layers[0]!.id);
    expect(layersOf(gone)).toBe("Saved+");
  });

  it("drops content that never showed when newer content comes (rule 1)", () => {
    let state = want(settled("Reading"), content("Running"), false);
    const waiting = shownLayer(state)!.id;
    state = want(state, content("Checking"), false);
    state = want(state, content("Waiting"), false);
    expect(layersOf(state)).toBe("Reading- Waiting~");
    // The newest content takes the element of the content it replaced, so it arrives on time.
    expect(shownLayer(state)?.id).toBe(waiting);
  });

  it("removes content that never showed without a leaving of its own", () => {
    const state = want(want(settled("Reading"), content("Running"), false), null, false);
    expect(layersOf(state)).toBe("Reading-");
  });

  it("holds seen content for its dwell, then shows only the latest change (rules 1 and 2)", () => {
    let state = wholeNow(settled("Restarted"));
    const id = state.dwelling!;
    state = want(state, content("Connecting"), false);
    state = want(state, content("Connected"), false);
    expect(layersOf(state)).toBe("Restarted+");
    state = dwelt(state, id);
    expect(layersOf(state)).toBe("Restarted- Connected~");
  });

  it("drops a waiting change when the place returns to what it shows", () => {
    let state = wholeNow(settled("Restarted"));
    state = want(want(state, content("Connecting"), false), content("Restarted"), false);
    expect(state.pending).toBeNull();
    expect(layersOf(dwelt(state, state.dwelling!))).toBe("Restarted+");
  });

  it("waits for the dwell before it removes seen content, too", () => {
    let state = wholeNow(settled("Restarted"));
    state = want(state, null, false);
    expect(layersOf(state)).toBe("Restarted+");
    expect(layersOf(dwelt(state, state.dwelling!))).toBe("Restarted-");
    expect(dwelt(state, state.dwelling!).layers[0]?.leaving).toBe("removed");
  });

  it("lets a failure or the person's own change through at once", () => {
    const state = want(wholeNow(settled("Saving")), content("Could not save"), true);
    expect(layersOf(state)).toBe("Saving- Could not save~");
  });

  it("lets an arrival that was cut off leave at once, since nobody saw it whole", () => {
    const arriving = want(initialPresence(null, true), content("Restarted"), false);
    expect(layersOf(want(arriving, null, false))).toBe("Restarted-");
  });

  it("turns leaving content around when it comes back, dropping what waited for it", () => {
    let state = want(settled("Saving"), content("Saved"), false);
    state = want(state, content("Saving"), false);
    expect(layersOf(state)).toBe("Saving+");
    expect(shownLayer(state)?.returning).toBe(true);
    state = returned(state, shownLayer(state)!.id);
    expect(shownLayer(state)).toMatchObject({ returning: false, still: true });
    // Whole again, it dwells again.
    expect(state.dwelling).toBe(shownLayer(state)?.id);
  });

  it("renews the shown content in place, and a removed layer stays gone", () => {
    const state = settled("Saving");
    const renewed = want(state, { key: "Saving", node: "Saving…" }, false);
    expect(shownLayer(renewed)?.node).toBe("Saving…");
    expect(left(renewed, shownLayer(renewed)!.id)).toBe(renewed);
  });
});
