import { expect, it } from "vitest";

import { startRoomOf } from "../src/features/conversation/view/conversation-list/start-room";

/** A failure that says one line, and the room above the first row while there is none. */
const ONE_LINE = 62;
const NO_FAILURE = 24;
const TWO_LINES = 80;

it("keeps the line's place open while the conversation goes on before the first row", () => {
  expect(startRoomOf(false, NO_FAILURE)).toBe(ONE_LINE);
  expect(startRoomOf(false, ONE_LINE)).toBe(ONE_LINE);
});

it("gives a failure of two lines all of its height", () => {
  expect(startRoomOf(false, TWO_LINES)).toBe(TWO_LINES);
});

it("closes the place over the conversation's first row", () => {
  expect(startRoomOf(true, NO_FAILURE)).toBe(NO_FAILURE);
});
