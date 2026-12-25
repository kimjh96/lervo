import { describe, expect, it } from "vitest";

import { changedIdleTimerPaths } from "../lib/idle-timer-allowlist.mjs";

const allowlist = (entries, scope = ["apps/a/src"]) =>
  JSON.stringify({ schemaVersion: 2, scope, entries });
const entry = (path, kind = "rearm", count = 1) => ({ path, kind, count, reason: "Bounded work." });
const base = [entry("apps/a.ts"), entry("apps/b.ts"), entry("apps/b.ts", "loop")];

describe("which paths an idle timer allowlist change names", () => {
  it("names the source of an entry that joined, left, moved, or changed, once each", () => {
    const joined = [...base, entry("apps/c.ts")];
    expect(changedIdleTimerPaths(allowlist(base), allowlist(joined))).toEqual(["apps/c.ts"]);
    expect(changedIdleTimerPaths(allowlist(joined), allowlist(base))).toEqual(["apps/c.ts"]);
    expect(
      changedIdleTimerPaths(allowlist(base), allowlist([entry("apps/moved.ts"), ...base.slice(1)])),
    ).toEqual(["apps/a.ts", "apps/moved.ts"]);
    const recounted = [base[0], entry("apps/b.ts", "rearm", 2), entry("apps/b.ts", "loop", 2)];
    expect(changedIdleTimerPaths(allowlist(base), allowlist(recounted))).toEqual(["apps/b.ts"]);
  });

  it("names nothing when no entry changed, also when entries of other paths changed places", () => {
    expect(changedIdleTimerPaths(allowlist(base), allowlist(base))).toEqual([]);
    const reordered = [base[1], base[0], base[2]];
    expect(changedIdleTimerPaths(allowlist(base), allowlist(reordered))).toEqual([]);
  });

  it("cannot name the paths of another scope, an entry without a path, or no allowlist", () => {
    expect(
      changedIdleTimerPaths(allowlist(base), allowlist(base, ["apps/a/src", "apps/b/src"])),
    ).toBeNull();
    const { path: _path, ...withoutPath } = base[0];
    for (const broken of [withoutPath, entry(""), null])
      expect(changedIdleTimerPaths(allowlist(base), allowlist([...base, broken]))).toBeNull();
    for (const text of ["", "{}", "[]", "null", '{"entries":{}}'])
      expect(changedIdleTimerPaths(allowlist(base), text), text).toBeNull();
  });
});
