import { describe, expect, it } from "vitest";

import {
  StoredContentUnreadNow,
  storedObjectFailure,
  storedReadFailure,
} from "../src/stored-object-failure.js";

describe("what a failed read says of a stored object", () => {
  it.each([
    ["not_found", "absent"],
    ["pruned", "absent"],
    ["knowledge_content_missing", "absent"],
    ["corrupt_object", "invalid"],
    ["invalid_uri", "invalid"],
    ["unsafe_path", "invalid"],
    ["EIO", null],
    ["EMFILE", null],
  ])("%s: %s", (code, said) => {
    expect(storedObjectFailure(Object.assign(new Error(code), { code }))).toBe(said);
  });

  it.each([new Error("no code"), "a text", null])("nothing for %s", (error) => {
    expect(storedObjectFailure(error)).toBeNull();
  });
});

describe("how a failed read is thrown", () => {
  it("says that content did not open now, by the failure's own code", () => {
    const failure = Object.assign(new Error("too many"), { code: "EMFILE" });
    const thrown = storedReadFailure(failure);
    expect(thrown).toBeInstanceOf(StoredContentUnreadNow);
    expect(thrown).toMatchObject({ code: "EMFILE", cause: failure });
  });

  it.each([
    Object.assign(new Error("gone"), { code: "not_found" }),
    Object.assign(new Error("damaged"), { code: "corrupt_object" }),
    new Error("a defect without a code"),
  ])("leaves any other failure as it is: %s", (failure) => {
    expect(storedReadFailure(failure)).toBe(failure);
  });
});
