import { describe, expect, it } from "vitest";

import { openFailure } from "../src/features/conversation/model/controller";
import { RequestFailure } from "../src/ports";

describe("a conversation that could not open", () => {
  it("names the process that holds the session, and keeps any other code", () => {
    expect(
      openFailure(
        new RequestFailure("session_start_failed", {
          reason: "running_elsewhere",
          process: "60414",
        }),
      ),
    ).toEqual({ error: "session_running_elsewhere", errorProcess: "60414" });
    expect(
      openFailure(new RequestFailure("session_start_failed", { reason: "task_failed" })),
    ).toEqual({ error: "session_start_failed", errorProcess: null });
    expect(openFailure(new RequestFailure("workspace_not_found"))).toEqual({
      error: "workspace_not_found",
      errorProcess: null,
    });
    expect(openFailure(new Error("socket"))).toEqual({
      error: "session_open_failed",
      errorProcess: null,
    });
  });
});
