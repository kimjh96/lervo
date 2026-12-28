import { describe, expect, it } from "vitest";

import { failureCode, ImageFailure, RequestFailure } from "../src/ports";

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
