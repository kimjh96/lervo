import { describe, expect, it } from "vitest";

import { NO_SESSION, shownSession } from "../src/features/conversation/model/shown-session";

describe("shownSession", () => {
  it("keeps the conversation while the window holds no session's items", () => {
    expect(shownSession(NO_SESSION, null)).toBe(NO_SESSION);
  });

  it("continues work just sent, or a conversation still opening, into its session", () => {
    const opened = shownSession(NO_SESSION, "ses_1");
    expect(opened).toEqual({ sessionId: "ses_1", key: NO_SESSION.key });
    expect(shownSession(opened, "ses_1")).toBe(opened);
    // A window that lets its rows go keeps the conversation it showed.
    expect(shownSession(opened, null)).toBe(opened);
  });

  // Item ids are positions in a session, so a stopped session's rows and the live session that
  // reopened it share ids that name different items (pli_3245e595, pli_885d6482).
  it("starts another conversation when the window holds another session's items", () => {
    const stored = shownSession(NO_SESSION, "ses_old");
    const live = shownSession(stored, "ses_new");
    expect(live).toEqual({ sessionId: "ses_new", key: stored.key + 1 });
    expect(shownSession(live, "ses_old").key).toBe(live.key + 1);
  });
});
