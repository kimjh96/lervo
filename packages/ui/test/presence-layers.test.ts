// What a Presence place shows as its content changes (ADE motion, "The six motion rules", 1 to 3).
import { describe, expect, it } from "vitest";

import {
  dwelt,
  initialPresence,
  left,
  type PresenceState,
  returned,
  showsNothing,
  shownLayer,
  want,
  whole,
} from "../src/presence-layers/presence-layers";

const content = (key: string) => ({ key, node: key });
/** The layers as `key+` for the shown one and `key-` for a leaving one. */
const layersOf = (state: PresenceState) =>
  state.layers.map((layer) => `${layer.key}${layer.leaving === false ? "+" : "-"}`).join(" ");
const settled = (key: string) => initialPresence(content(key), false);
const wholeNow = (state: PresenceState) => whole(state, shownLayer(state)!.id);

describe("a Presence place", () => {
  it("lets the old content leave while the new arrives (rule 3)", () => {
    const state = want(settled("Saving"), content("Saved"), false);
    expect(layersOf(state)).toBe("Saving- Saved+");
    expect(state.layers[0]?.leaving).toBe("replaced");
    const gone = left(state, state.layers[0]!.id);
    expect(layersOf(gone)).toBe("Saved+");
  });

  it("lets content cut off before it showed leave from as far as it came (rules 1 and 3)", () => {
    let state = want(settled("Reading"), content("Running"), false);
    state = want(state, content("Checking"), false);
    state = want(state, content("Waiting"), false);
    expect(layersOf(state)).toBe("Reading- Running- Checking- Waiting+");
    // Each arrival has its own element, so the newest starts from nothing.
    expect(new Set(state.layers.map((layer) => layer.id)).size).toBe(4);
    expect(shownLayer(state)?.still).toBe(false);
  });

  it("removes content that never showed by its own leaving", () => {
    const state = want(want(settled("Reading"), content("Running"), false), null, false);
    expect(layersOf(state)).toBe("Reading- Running-");
    expect(state.layers[1]?.leaving).toBe("removed");
  });

  it("holds seen content for its dwell, then shows only the latest change (rules 1 and 2)", () => {
    let state = wholeNow(settled("Restarted"));
    const id = state.dwelling!;
    state = want(state, content("Connecting"), false);
    state = want(state, content("Connected"), false);
    expect(layersOf(state)).toBe("Restarted+");
    state = dwelt(state, id);
    expect(layersOf(state)).toBe("Restarted- Connected+");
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
    expect(layersOf(state)).toBe("Saving- Could not save+");
  });

  it("lets an arrival that was cut off leave at once, since nobody saw it whole", () => {
    const arriving = want(initialPresence(null, true), content("Restarted"), false);
    expect(layersOf(want(arriving, null, false))).toBe("Restarted-");
  });

  it("turns leaving content around when it comes back, and lets what replaced it leave", () => {
    let state = want(settled("Saving"), content("Saved"), false);
    state = want(state, content("Saving"), false);
    // It keeps its place in the order, so its element is not put in again.
    expect(layersOf(state)).toBe("Saving+ Saved-");
    // It turns where it is, without an arrival of its own.
    expect(shownLayer(state)).toMatchObject({ returning: true, still: true });
    state = returned(state, shownLayer(state)!.id);
    expect(shownLayer(state)).toMatchObject({ returning: false, still: true });
    // Whole again, it dwells again.
    expect(state.dwelling).toBe(shownLayer(state)?.id);
  });

  it("shows content that comes to an empty place at once while its holder arrives", () => {
    const empty = initialPresence(null, true);
    const joined = want(empty, content("image"), false, "arrives");
    expect(shownLayer(joined)?.still).toBe(true);
    // Once the holder shows whole, content arrives by its own fade again.
    expect(shownLayer(want(empty, content("image"), false, "shows"))?.still).toBe(false);
    // A crossing keeps its own clock inside an arriving holder, so the two still sum to one.
    const crossed = want(settled("Saving"), content("Saved"), true, "arrives");
    expect(crossed.layers.map((layer) => layer.still)).toEqual([true, false]);
  });

  it("holds its place for nothing that shows nothing yet, as a wait too short to name", () => {
    let state = settled("Remove");
    state = want(state, content("wait"), false);
    const wait = shownLayer(state)!.id;
    state = wholeNow(showsNothing(state, wait, true));
    expect(state.dwelling).toBeNull();
    expect(layersOf(want(state, content("Removed"), false))).toBe("Remove- wait- Removed+");
  });

  it("dwells on an empty layer from when it shows something", () => {
    // A layer that joined still, as in an arriving view, is whole the moment its words are there.
    const still = settled("wait");
    const id = shownLayer(still)!.id;
    let state = showsNothing(wholeNow(showsNothing(still, id, true)), id, false);
    expect(state.dwelling).toBe(id);
    state = want(state, content("Conversation"), false);
    expect(layersOf(state)).toBe("wait+");
    expect(layersOf(dwelt(state, id))).toBe("wait- Conversation+");
  });

  it("lets a waiting change in when the layer it waits for turns out to show nothing", () => {
    const still = wholeNow(settled("wait"));
    const id = shownLayer(still)!.id;
    const waiting = want(still, content("Conversation"), false);
    expect(layersOf(waiting)).toBe("wait+");
    expect(layersOf(showsNothing(waiting, id, true))).toBe("wait- Conversation+");
  });

  it("changes nothing in the place when a layer on its way out becomes empty", () => {
    const state = want(settled("wait"), content("Conversation"), false);
    const told = showsNothing(state, state.layers[0]!.id, true);
    expect(layersOf(told)).toBe("wait- Conversation+");
    expect(told.dwelling).toBe(state.dwelling);
  });

  it("renews the shown content in place, and a removed layer stays gone", () => {
    const state = settled("Saving");
    const renewed = want(state, { key: "Saving", node: "Saving…" }, false);
    expect(shownLayer(renewed)?.node).toBe("Saving…");
    expect(left(renewed, shownLayer(renewed)!.id)).toBe(renewed);
  });
});
