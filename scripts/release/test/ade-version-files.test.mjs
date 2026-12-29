import { describe, expect, it } from "vitest";

import { changedOnlyVersion } from "../../shared/ade-version-files.mjs";

const versions = { from: "0.2.0", to: "0.2.1" };
const lock = (ade, serde = "0.2.0") =>
  `name = "lervo-ade"\nversion = "${ade}"\n\nname = "serde"\nversion = "${serde}"\n`;

describe("whether a version file changed only the ADE's version", () => {
  it("passes the version line of JSON and TOML", () => {
    expect(changedOnlyVersion(lock("0.2.0"), lock("0.2.1"), versions)).toBe(true);
    const manifest = (version) => JSON.stringify({ name: "a", version, type: "module" }, null, 2);
    expect(changedOnlyVersion(manifest("0.2.0"), manifest("0.2.1"), versions)).toBe(true);
  });

  it("refuses another version, another field, and another line count", () => {
    for (const [before, after] of [
      [lock("0.2.0"), lock("0.2.2")],
      [lock("0.2.0"), lock("0.2.1", "0.3.0")],
      ['minimum = "0.2.0"', 'minimum = "0.2.1"'],
      [lock("0.2.0"), `${lock("0.2.1")}\n`],
    ])
      expect(changedOnlyVersion(before, after, versions), after).toBe(false);
  });
});
