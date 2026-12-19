// A speaker line's place starts again only where an earlier page changes it (pli_a6c47ffe).
import { describe, expect, it } from "vitest";

import { type SpeakerSeen, speakerSeen } from "../src/features/conversation/model/speaker-starts";

const shown: SpeakerSeen = { history: "itm_10", speaks: true, starts: 0 };

describe("speaker line places", () => {
  it("keeps a place whose line a landing page leaves as it was", () => {
    expect(speakerSeen(shown, "itm_1", true)).toEqual({
      history: "itm_1",
      speaks: true,
      starts: 0,
    });
  });

  it("starts a place again when a landing page changes its line, so the change shows at once", () => {
    expect(speakerSeen(shown, "itm_1", false)).toEqual({
      history: "itm_1",
      speaks: false,
      starts: 1,
    });
  });

  it("keeps a place whose line changes while no page lands, so the change moves", () => {
    expect(speakerSeen(shown, "itm_10", false)).toEqual({
      history: "itm_10",
      speaks: false,
      starts: 0,
    });
  });

  it("returns the same sight when nothing changed", () => {
    expect(speakerSeen(shown, "itm_10", true)).toBe(shown);
  });
});
