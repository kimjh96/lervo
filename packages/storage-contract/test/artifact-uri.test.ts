import { expect, it } from "vitest";

import { artifactUri } from "../src/index.js";

it("names an object by its algorithm and digest", () => {
  const digest = "a".repeat(64);
  expect(artifactUri(`sha256:${digest}`)).toBe(`lervo-cas://sha256/${digest}`);
});
