import { describe, expect, it } from "vitest";

import { readFailureLine, saveFailureLine } from "../src/work-save-failures.js";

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

  it("keeps a name or code only when it is an identifier, which no path or words can be", () => {
    const error = Object.assign(new Error("open /Users/someone/x"), {
      name: "Error at /Users/someone",
      code: "ENOENT /Users/someone/x",
    });
    expect(saveFailureLine("work_stop_unsaved", 1, error)).toBe(
      'work_save_failed notice=work_stop_unsaved try=1 error=Error "open /Users/someone/x"',
    );
  });
});

describe("why the work link could not read something (pli_bb8bbf91)", () => {
  it("names the line, the error with its code, and its causes, without a message", () => {
    const io = Object.assign(new Error("EACCES: permission denied, open '/repository/x'"), {
      code: "EACCES",
    });
    const store = Object.assign(new Error("store /repository did not open", { cause: io }), {
      name: "EventStoreError",
      code: "store_unreadable",
    });
    const error = new Error("records of /repository did not read", { cause: store });
    const line = readFailureLine("work_records_unreadable", error);
    expect(line).toBe(
      "work_records_unreadable error=Error cause=EventStoreError:store_unreadable cause=Error:EACCES",
    );
    expect(line).not.toContain("/repository");
  });

  it("stops after three causes, and says what was thrown when it is no error", () => {
    let error: unknown = Object.assign(new Error("deepest"), { code: 5 });
    for (const code of ["c3", "c2", "c1", "c0"])
      error = Object.assign(new Error("m", { cause: error }), { code });
    expect(readFailureLine("owner_delegate_unreadable", error)).toBe(
      "owner_delegate_unreadable error=Error:c0 cause=Error:c1 cause=Error:c2 cause=Error:c3",
    );
    expect(readFailureLine("owner_delegate_unreadable", undefined)).toBe(
      "owner_delegate_unreadable error=thrown=undefined",
    );
  });
});
