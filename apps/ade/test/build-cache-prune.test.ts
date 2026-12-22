import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  INCREMENTAL_UNUSED_MS,
  pruneDue,
  pruneBuildCache,
  UNIT_UNUSED_MS,
  unusedIn,
  // @ts-expect-error The prune is a plain build script without type declarations.
} from "../scripts/build-cache-prune.mjs";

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

describe("pruning the shared Rust build cache (ADR-0870)", () => {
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
    expect(pruneBuildCache(target, { now })).toMatchObject({ caches: 1, units: 1 });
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
    pruneBuildCache(target, { now });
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
    pruneBuildCache(target, { now });
    expect(existsSync(join(profile, "deps", "libproc_macro2-aaaa.rlib"))).toBe(false);
    expect(existsSync(join(profile, ".fingerprint", "proc-macro2-aaaa"))).toBe(false);
    expect(existsSync(join(profile, ".fingerprint", "proc-macro2-bbbb"))).toBe(true);
  });

  it("keeps the directory under its bound: incremental caches first, then the profiles", () => {
    const target = directory();
    const profile = join(target, "debug");
    unit(profile, "serde-fresh", now, { bytes: 100 });
    cache(profile, "a-1", now, 1000);
    const trimmed = pruneBuildCache(target, { bound: 500, now });
    expect(existsSync(join(profile, "incremental"))).toBe(false);
    expect(existsSync(join(profile, "deps"))).toBe(true);
    expect(trimmed.after).toBeLessThanOrEqual(500);
    writeFileSync(join(profile, ".cargo-build-lock"), "");
    pruneBuildCache(target, { bound: 10, now });
    expect(readdirSync(profile)).toEqual([".cargo-build-lock"]);
  });

  it("over the bound, drops another worktree's older builds before the ones in use", () => {
    const target = directory();
    const profile = join(target, "debug");
    unit(profile, "lervo_ade-removed", now - 2 * day, { bytes: 1000 });
    unit(profile, "lervo_ade-current", now, { bytes: 100 });
    unit(profile, "serde-only", now - 30 * day, { bytes: 100 });
    pruneBuildCache(target, { bound: 5000, now });
    expect(existsSync(join(profile, "deps", "liblervo_ade-removed.rlib"))).toBe(true);
    pruneBuildCache(target, { bound: 800, now });
    expect(existsSync(join(profile, "deps", "liblervo_ade-removed.rlib"))).toBe(false);
    expect(existsSync(join(profile, "deps", "liblervo_ade-current.rlib"))).toBe(true);
    expect(existsSync(join(profile, "deps", "libserde-only.rlib"))).toBe(true);
  });

  it("drops an older run of a build script, and keeps the script a newer run used", () => {
    const target = directory();
    const profile = join(target, "debug");
    const old = now - UNIT_UNUSED_MS - day;
    const script = join(profile, "build", "lervo-ade-script");
    mkdirSync(script, { recursive: true });
    age(old, script);
    for (const [name, at] of [
      ["lervo-ade-old", old],
      ["lervo-ade-new", now],
    ] as const) {
      const out = join(profile, "build", name, "out");
      mkdirSync(out, { recursive: true });
      age(at, out, join(profile, "build", name));
    }
    expect(unusedIn(profile, now).units).toEqual([{ place: "build", stem: "lervo-ade-old" }]);
    pruneBuildCache(target, { now });
    expect(readdirSync(join(profile, "build")).sort()).toEqual([
      "lervo-ade-new",
      "lervo-ade-script",
    ]);
  });

  it("prunes at most once a day", () => {
    const target = directory();
    expect(pruneDue(target)).toBe(true);
    pruneBuildCache(target);
    expect(pruneDue(target)).toBe(false);
    age(now - day - 60_000, join(target, ".lervo-pruned"));
    expect(pruneDue(target)).toBe(true);
  });
});

describe("the shared cache's size", () => {
  it("counts a file Cargo hard-linked into two places once", async () => {
    const { linkSync } = await import("node:fs");
    // @ts-expect-error The prune is a plain build script without type declarations.
    const { sizeOf } = await import("../scripts/build-cache-prune.mjs");
    const target = directory();
    writeFileSync(join(target, "a"), "x".repeat(100));
    linkSync(join(target, "a"), join(target, "b"));
    expect(sizeOf(target)).toBe(100);
  });
});
