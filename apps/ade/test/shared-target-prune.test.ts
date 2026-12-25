import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  INCREMENTAL_UNUSED_MS,
  pruneDue,
  pruneSharedTarget,
  UNIT_UNUSED_MS,
  unusedIn,
  // @ts-expect-error The prune is a plain build script without type declarations.
} from "../scripts/shared-target-prune.mjs";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function directory(): string {
  const made = mkdtempSync(join(tmpdir(), "lervo-prune-"));
  directories.push(made);
  return made;
}

/** Sets the modification time of `paths` to `at`. */
function age(at: number, ...paths: string[]) {
  for (const path of paths) utimesSync(path, at / 1000, at / 1000);
}

/**
 * A unit as Cargo leaves it, last built at `at`: its dep-info and output under the crate's name,
 * and its fingerprint under the package's, which `fingerprintAt` may date apart.
 */
function unit(
  profile: string,
  stem: string,
  at: number,
  { bytes = 10, packageStem = stem, fingerprintAt = at } = {},
) {
  mkdirSync(join(profile, "deps"), { recursive: true });
  const fingerprints = join(profile, ".fingerprint", packageStem);
  mkdirSync(fingerprints, { recursive: true });
  const info = join(profile, "deps", `${stem}.d`);
  const output = join(profile, "deps", `lib${stem}.rlib`);
  writeFileSync(info, `${output}: src/lib.rs\n`);
  writeFileSync(output, "x".repeat(bytes));
  writeFileSync(join(fingerprints, "lib"), "");
  age(at, info, output);
  age(fingerprintAt, join(fingerprints, "lib"), fingerprints);
}

/** An incremental cache last written at `at`. */
function cache(profile: string, name: string, at: number, bytes = 10) {
  const place = join(profile, "incremental", name);
  mkdirSync(place, { recursive: true });
  writeFileSync(join(place, "query-cache.bin"), "x".repeat(bytes));
  age(at, join(place, "query-cache.bin"), place);
}

const now = Date.now();
const day = 24 * 60 * 60 * 1000;

describe("pruning the shared Rust build cache (pli_8be15a11)", () => {
  it("drops incremental caches untouched for three days and builds a newer one followed", () => {
    const target = directory();
    const profile = join(target, "debug");
    unit(profile, "serde-new", now - day);
    unit(profile, "serde-old", now - UNIT_UNUSED_MS - 2 * day);
    cache(profile, "lervo_session_host-recent", now - day);
    cache(profile, "lervo_session_host-stale", now - INCREMENTAL_UNUSED_MS - day);
    expect(unusedIn(profile, now)).toEqual({
      caches: ["lervo_session_host-stale"],
      units: [{ place: "deps", stem: "serde-old" }],
    });
    expect(pruneSharedTarget(target, { now })).toMatchObject({ caches: 1, units: 1 });
    expect(existsSync(join(profile, "deps", "libserde-old.rlib"))).toBe(false);
    expect(existsSync(join(profile, ".fingerprint", "serde-old"))).toBe(false);
    expect(existsSync(join(profile, "deps", "libserde-new.rlib"))).toBe(true);
    expect(existsSync(join(profile, "incremental", "lervo_session_host-recent"))).toBe(true);
    expect(existsSync(join(profile, "incremental", "lervo_session_host-stale"))).toBe(false);
  });

  it("keeps a crate's only build however old: Cargo rewrites nothing it reuses (Bora)", () => {
    const target = directory();
    const profile = join(target, "debug");
    unit(profile, "serde-only", now - UNIT_UNUSED_MS - day);
    expect(unusedIn(profile, now).units).toEqual([]);
    pruneSharedTarget(target, { now });
    expect(existsSync(join(profile, "deps", "libserde-only.rlib"))).toBe(true);
  });

  it("finds a fingerprint by its hash under the package's name, to date and remove it", () => {
    const target = directory();
    const profile = join(target, "debug");
    const old = now - UNIT_UNUSED_MS - 2 * day;
    // The old build's dep-info is old, but its fingerprint says it ran a day ago: it stays.
    unit(profile, "proc_macro2-aaaa", old, {
      packageStem: "proc-macro2-aaaa",
      fingerprintAt: now - day,
    });
    unit(profile, "proc_macro2-bbbb", now, { packageStem: "proc-macro2-bbbb" });
    expect(unusedIn(profile, now).units).toEqual([]);
    // Once its fingerprint is old too, both its output and its fingerprint go.
    unit(profile, "proc_macro2-aaaa", old, { packageStem: "proc-macro2-aaaa" });
    expect(unusedIn(profile, now).units).toEqual([{ place: "deps", stem: "proc_macro2-aaaa" }]);
    pruneSharedTarget(target, { now });
    expect(existsSync(join(profile, "deps", "libproc_macro2-aaaa.rlib"))).toBe(false);
    expect(existsSync(join(profile, ".fingerprint", "proc-macro2-aaaa"))).toBe(false);
    expect(existsSync(join(profile, ".fingerprint", "proc-macro2-bbbb"))).toBe(true);
  });

  it("keeps the directory under its bound: incremental caches first, then the profiles", () => {
    const target = directory();
    const profile = join(target, "debug");
    unit(profile, "serde-fresh", now, { bytes: 100 });
    cache(profile, "a-1", now, 1000);
    const trimmed = pruneSharedTarget(target, { bound: 500, now });
    expect(existsSync(join(profile, "incremental"))).toBe(false);
    expect(existsSync(join(profile, "deps"))).toBe(true);
    expect(trimmed.after).toBeLessThanOrEqual(500);
    pruneSharedTarget(target, { bound: 10, now });
    expect(existsSync(profile)).toBe(false);
  });

  it("counts the packages whose builds it cannot read, and leaves them", () => {
    const target = directory();
    const build = join(target, "debug", "build");
    const known = join(build, "serde-0123456789abcdef");
    const unknown = join(build, "own-crate", "0123456789abcdef", "out");
    for (const path of [known, unknown]) mkdirSync(path, { recursive: true });
    expect(pruneSharedTarget(target, { now }).unread).toBe(1);
    expect(existsSync(unknown)).toBe(true);
  });

  it("prunes at most once a day", () => {
    const target = directory();
    expect(pruneDue(target)).toBe(true);
    pruneSharedTarget(target);
    expect(pruneDue(target)).toBe(false);
    age(now - day - 60_000, join(target, ".lervo-pruned"));
    expect(pruneDue(target)).toBe(true);
  });
});

describe("the shared cache's size", () => {
  it("counts a file Cargo hard-linked into two places once", async () => {
    const { linkSync } = await import("node:fs");
    // @ts-expect-error The prune is a plain build script without type declarations.
    const { sizeOf } = await import("../scripts/shared-target-prune.mjs");
    const target = directory();
    writeFileSync(join(target, "a"), "x".repeat(100));
    linkSync(join(target, "a"), join(target, "b"));
    expect(sizeOf(target)).toBe(100);
  });
});
