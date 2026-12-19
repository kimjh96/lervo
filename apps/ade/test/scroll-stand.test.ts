import { describe, expect, it } from "vitest";

import { scrollStand } from "../src/features/conversation/view/scroll-stand";

const END_ROOM = 20;

describe("scrollStand", () => {
  it("writes each change from where the scroll stands and reports the part it cannot stand at", () => {
    const stand = scrollStand();
    stand.heard(-100);
    expect([136.640625, 173.28125, 209.921875].map((offset) => stand.asked(offset))).toEqual([
      37, 36, 37,
    ]);
    expect(stand.heard(-210)).toBeCloseTo(209.921875, 6);
  });

  it("keeps no part once the scroll stands at the end", () => {
    const stand = scrollStand();
    stand.asked(0.4);
    expect(stand.heard(0)).toBe(0);
    expect(stand.heard(-30)).toBe(30);
  });

  it("judges a row's change of size where the scroll stands, not at the part the virtualizer keeps", () => {
    const stand = scrollStand();
    stand.heard(0);
    expect(stand.asked(19.765625)).toBe(20);
    expect(stand.heard(-20)).toBe(19.765625);
    expect(stand.movesWith(20, 19.765625, END_ROOM)).toBe(true);
  });

  it("keeps the end room's growth at the end while the scroll stands inside the room", () => {
    const stand = scrollStand();
    expect(stand.movesWith(20, stand.heard(-19), END_ROOM)).toBe(false);
  });

  it("judges a row's change of size where the scroll will stand once the virtualizer's move is written", () => {
    const stand = scrollStand();
    stand.asked(1346.421875);
    stand.heard(-1346);
    // A later page lands: the virtualizer moves its offset 7200 px to keep the reader's row and
    // measures the landing's rows before it writes that move.
    expect(stand.movesWith(7148, 8546.421875, END_ROOM)).toBe(true);
    expect(stand.movesWith(8600, 8546.421875, END_ROOM)).toBe(false);
  });
});
