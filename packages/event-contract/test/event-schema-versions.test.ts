import { describe, expect, it } from "vitest";

import { writableEventSchemaVersion, writerEventSchemaVersion } from "../src/index.js";

describe("the version an event writer uses", () => {
  it("is the default where the storage names none", () => {
    expect(writerEventSchemaVersion(undefined)).toBe(writableEventSchemaVersion);
  });

  it("is the version the repository selected", () => {
    expect(writerEventSchemaVersion(20)).toBe(20);
  });
});
