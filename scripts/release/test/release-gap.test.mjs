import { describe, expect, it } from "vitest";

import { inspectReleaseGap } from "../lib/release-gap.mjs";

// A fake git: `show` returns main's package.json, `ls-remote` lists the remote tag when present.
const git =
  ({ version = "0.2.0", tagged = false, showFails = false, lsRemoteFails = false } = {}) =>
  async ([command]) => {
    if (command === "show") {
      if (showFails) throw new Error("no such ref");
      return { stdout: JSON.stringify({ name: "@lervo/cli", version }) };
    }
    if (lsRemoteFails) throw new Error("network");
    return { stdout: tagged ? `${"a".repeat(40)}\trefs/tags/v${version}\n` : "" };
  };

describe("release gap", () => {
  it("opens while main's CLI version has no tag on the remote", async () => {
    expect(await inspectReleaseGap({ run: git() })).toEqual({
      status: "gap",
      reason: "release_tag_missing",
      version: "0.2.0",
      tag: "v0.2.0",
    });
  });

  it("is clear once the tag exists", async () => {
    expect(await inspectReleaseGap({ run: git({ tagged: true }) })).toMatchObject({
      status: "clear",
      reason: "release_tagged",
    });
  });

  it("lets the release candidate itself through", async () => {
    expect(await inspectReleaseGap({ run: git(), headRef: "lervo/release-cli" })).toMatchObject({
      status: "clear",
      reason: "release_candidate",
    });
  });

  it("reports unknown, not clear, when main or the remote cannot be read", async () => {
    for (const options of [{ showFails: true }, { lsRemoteFails: true }, { version: "next" }])
      expect((await inspectReleaseGap({ run: git(options) })).status).toBe("unknown");
  });
});
