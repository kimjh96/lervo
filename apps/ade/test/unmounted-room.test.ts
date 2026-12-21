import { describe, expect, it } from "vitest";

import { unmountedRoom } from "../src/features/conversation/view/unmounted-room";

// Five rows of 100 px, index 0 the newest; rows 1 to 3 mount. The room under the newest row is 120
// px and the room above the first 40 px, as the list counts them.
const counted = (endRoom: number, startRoom: number) => ({
  total: endRoom + 500 + startRoom,
  paddingStart: endRoom,
  paddingEnd: startRoom,
  newest: endRoom + 100,
  earliest: endRoom + 400,
});

describe("unmountedRoom", () => {
  it("pads the mounted rows by the rows not mounted on either side", () => {
    expect(unmountedRoom(counted(120, 40))).toEqual({
      paddingBlockStart: 100,
      paddingBlockEnd: 100,
    });
  });

  it("pads them the same whatever rooms the list counted", () => {
    // The dock grew the end room by 64 px and the earlier line opened, a frame before the list
    // learned either: the padding, and so every row on screen, stays where the boxes put it.
    expect(unmountedRoom(counted(184, 62))).toEqual(unmountedRoom(counted(120, 40)));
  });

  it("pads every row as earlier when none mounts", () => {
    expect(unmountedRoom({ ...counted(120, 40), newest: undefined, earliest: undefined })).toEqual({
      paddingBlockStart: 500,
      paddingBlockEnd: 0,
    });
  });
});
