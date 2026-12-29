import { describe, expect, it } from "vitest";

import { failureCode, failureDetails, ImageFailure, RequestFailure } from "../src/ports";

describe("the code a failure shows", () => {
  it("is the core's own for a request the core refused, not the broader one that carries it", () => {
    const refused = new RequestFailure("application_failed", {
      coreCode: "repository_registry_path_invalid",
    });
    expect(failureCode(refused)).toBe("repository_registry_path_invalid");
    const mapped = new RequestFailure("question_not_open", { coreCode: "questions_unsupported" });
    expect(failureCode(mapped)).toBe("questions_unsupported");
  });

  it("is the protocol's when the core named none", () => {
    expect(failureCode(new RequestFailure("application_timeout"))).toBe("application_timeout");
    const invalid = new RequestFailure("application_failed", { reason: "result_invalid" });
    expect(failureCode(invalid)).toBe("application_failed");
  });

  it("is the image's for an image, and says when the session host could not be reached", () => {
    expect(failureCode(new ImageFailure("image_unreadable"))).toBe("image_unreadable");
    expect(failureCode(new Error("offline"))).toBe("session_host_unavailable");
  });
});

describe("what a failure opens to", () => {
  it("names the core's code once and keeps what else the refusal said", () => {
    const refused = new RequestFailure("application_failed", {
      coreCode: "provider_cli_unavailable",
      stage: "start",
      reason: "not_found",
    });
    expect(failureDetails(refused)).toEqual({
      code: "provider_cli_unavailable",
      parameters: { stage: "start", reason: "not_found" },
    });
  });

  it("keeps every parameter when the core named no code, and none for another failure", () => {
    const invalid = new RequestFailure("application_failed", { reason: "result_invalid" });
    expect(failureDetails(invalid).parameters).toEqual({ reason: "result_invalid" });
    expect(failureDetails(new Error("offline"))).toEqual({
      code: "session_host_unavailable",
      parameters: {},
    });
  });
});
