import { describe, expect, it } from "vitest";

import { storedObjectFailure } from "../src/stored-object-failure.js";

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
