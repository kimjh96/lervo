import { describe, expect, it } from "vitest";
import type { ProviderCliIdentity, UnidentifiedProviderCli } from "../src/provider-cli-identity.js";
import { retainedProviderCliCache, type ProviderCliCache } from "../src/provider-cli-store.js";

// ADR-0863: a rewrite keeps the identities a resolution did not see, and drops one only when the
// same provider path now resolves to another real path, content hash, or version.

function identity(
  overrides: Partial<ProviderCliIdentity> & { identityHash: string },
): ProviderCliIdentity {
  return {
    provider: "claude",
    executable: "/usr/local/bin/claude",
    realPath: "/opt/claude/2.1.337/claude",
    fingerprint: "fingerprint",
    versionOutputHash: null,
    environment: { PATH: "/usr/bin:/bin" },
    version: "2.1.337",
    executableHash: "content-a",
    ...overrides,
  };
}

function entry(identityHash: string): ProviderCliCache["entries"][number] {
  return {
    identityHash,
    result: { admitted: true, probeResultHash: `probe-${identityHash}` },
    probedAt: "2026-12-22T00:00:00.000Z",
    failures: 0,
  };
}

function cache(identities: ProviderCliIdentity[]): ProviderCliCache {
  return {
    schemaVersion: 3,
    environment: { PATH: "/usr/bin:/bin" },
    detectedAt: "2026-12-22T00:00:00.000Z",
    paths: { codex: [], claude: identities.map((item) => item.executable) },
    detectionFailure: null,
    identities,
    entries: identities.map((item) => entry(item.identityHash)),
  };
}

const hashes = (items: { identityHash: string }[]) => items.map((item) => item.identityHash);

describe("retainedProviderCliCache", () => {
  it("drops a kept identity when the same path now reports another version", () => {
    const prior = identity({ identityHash: "old-version" });
    const observed = identity({ identityHash: "new-version", version: "2.1.338" });
    const kept = retainedProviderCliCache(cache([prior]), {
      identities: [observed],
      entries: [entry("new-version")],
      unidentified: [],
    });
    expect(hashes(kept.identities)).toEqual(["new-version"]);
    expect(hashes(kept.entries)).toEqual(["new-version"]);
  });

  it("drops a kept identity when the same path now resolves to another real path", () => {
    const prior = identity({ identityHash: "old-target" });
    const observed = identity({ identityHash: "new-target", realPath: "/opt/claude/next/claude" });
    const kept = retainedProviderCliCache(cache([prior]), {
      identities: [observed],
      entries: [entry("new-target")],
      unidentified: [],
    });
    expect(hashes(kept.identities)).toEqual(["new-target"]);
    expect(hashes(kept.entries)).toEqual(["new-target"]);
  });

  it("keeps a provider's other path when only one of its paths changed", () => {
    const otherPath = identity({
      identityHash: "other-path",
      executable: "/Users/owner/.local/bin/claude",
      realPath: "/Users/owner/.local/share/claude/claude",
      executableHash: "content-b",
    });
    const observed = identity({ identityHash: "changed-path", executableHash: "content-c" });
    const kept = retainedProviderCliCache(cache([otherPath]), {
      identities: [observed],
      entries: [entry("changed-path")],
      unidentified: [],
    });
    expect(hashes(kept.identities)).toEqual(["changed-path", "other-path"]);
    expect(hashes(kept.entries)).toEqual(["changed-path", "other-path"]);
  });

  it("keeps the identities this resolution saw when kept ones reach the bound of 32", () => {
    const carried = Array.from({ length: 32 }, (_, index) =>
      identity({ identityHash: `kept-${index}`, executable: `/kept/${index}/claude` }),
    );
    const observed = identity({ identityHash: "seen-now", executable: "/seen/claude" });
    const kept = retainedProviderCliCache(cache(carried), {
      identities: [observed],
      entries: [entry("seen-now")],
      unidentified: [],
    });
    expect(kept.identities).toHaveLength(32);
    expect(kept.identities[0]?.identityHash).toBe("seen-now");
    expect(hashes(kept.identities)).not.toContain("kept-31");
    expect(kept.entries[0]?.identityHash).toBe("seen-now");
    expect(kept.entries).toHaveLength(32);
  });

  const prior = identity({ identityHash: "admitted" });
  /** What the version command left behind at `prior`'s path, on its bytes unless changed. */
  const unidentified = (changes: Partial<UnidentifiedProviderCli>): UnidentifiedProviderCli => ({
    provider: prior.provider,
    executable: prior.executable,
    realPath: prior.realPath,
    executableHash: prior.executableHash,
    environment: prior.environment,
    withoutVersion: false,
    ...changes,
  });

  it.each([
    ["other bytes whose version check did not finish", { executableHash: "content-b" }, []],
    ["another real path", { realPath: "/opt/claude/next/claude" }, []],
    ["the same bytes, which now print no version", { withoutVersion: true }, []],
    ["the same bytes, whose version check did not finish", {}, ["admitted"]],
    [
      "no version under another environment",
      { withoutVersion: true, environment: { PATH: "/bin" } },
      ["admitted"],
    ],
    ["no version at another path", { withoutVersion: true, executable: "/bin/x" }, ["admitted"]],
    ["no version of the other provider", { withoutVersion: true, provider: "codex" }, ["admitted"]],
  ] as const)("after a file it could not identify: %s", (_name, changes, stays) => {
    const kept = retainedProviderCliCache(cache([prior]), {
      identities: [],
      entries: [],
      unidentified: [unidentified(changes)],
    });
    expect(hashes(kept.identities)).toEqual(stays);
    expect(hashes(kept.entries)).toEqual(stays);
  });
});
