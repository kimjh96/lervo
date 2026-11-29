import { describe, expect, it } from "vitest";

import { openFailureCode } from "../src/features/conversation/model/controller";
import { RequestFailure } from "../src/ports";

describe("a conversation that could not open", () => {
  it("names a session another process runs, and keeps any other code", () => {
    expect(
      openFailureCode(new RequestFailure("session_start_failed", { reason: "running_elsewhere" })),
    ).toBe("session_running_elsewhere");
    expect(
      openFailureCode(new RequestFailure("session_start_failed", { reason: "task_failed" })),
    ).toBe("session_start_failed");
    expect(openFailureCode(new RequestFailure("workspace_not_found"))).toBe("workspace_not_found");
    expect(openFailureCode(new Error("socket"))).toBe("session_open_failed");
  });
});
