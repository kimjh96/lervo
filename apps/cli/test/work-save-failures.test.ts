import { describe, expect, it } from "vitest";

import { saveFailureLine } from "../src/work-save-failures.js";

describe("why the work link could not save something (pli_6e2c6336)", () => {
  it("names the line, the try, the error with its code, and its causes, on one line", () => {
    const cause = Object.assign(new Error("payload\ninvalid"), { code: "event_invalid" });
    const error = Object.assign(
      new Error("The stored event does not satisfy a schema.", { cause }),
      {
        name: "EventStoreError",
        code: "integrity_failed",
      },
    );
    expect(saveFailureLine("work_turn_unrecorded", 2, error)).toBe(
      'work_save_failed notice=work_turn_unrecorded try=2 error=EventStoreError:integrity_failed "The stored event does not satisfy a schema." cause=Error:event_invalid "payload"',
    );
  });

  it("replays the refusal of 2026-12-05, which no log showed", () => {
    expect(
      saveFailureLine("work_turn_unrecorded", 1, new TypeError("s.valueOf is not a function")),
    ).toBe(
      'work_save_failed notice=work_turn_unrecorded try=1 error=TypeError "s.valueOf is not a function"',
    );
  });

  it("cuts a long message, and says what was thrown when it is no error", () => {
    const line = saveFailureLine("work_stop_unsaved", 1, new Error("x".repeat(500)));
    expect(line).toContain(`"${"x".repeat(200)}"`);
    expect(line).not.toContain("x".repeat(201));
    expect(saveFailureLine("work_stop_unsaved", 1, "text")).toBe(
      "work_save_failed notice=work_stop_unsaved try=1 error=thrown=string",
    );
  });
});
