import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  adeTaggedVersions,
  applyAdeRelease,
  checkAdeRelease,
  planAdeRelease,
  planAdeTag,
} from "../lib/ade-release.mjs";
import { ADE_RELEASE_NOTES } from "../../shared/ade-version-files.mjs";
import { createReleaseIntent, loadReleaseIntents } from "../lib/release-intent.mjs";

const checkCommand = fileURLToPath(new URL("../commands/check-ade-release.mjs", import.meta.url));

const roots = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function write(root, path, content) {
  await mkdir(resolve(root, path, ".."), { recursive: true });
  await writeFile(resolve(root, path), content);
}

/**
 * An ADE with two programs at `version`, a library without one, and a CLI intent that ADE
 * preparation must not touch.
 */
async function ade(version = "0.1.0", engines = { lervo: ">=0.42.0" }) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-ade-release-"));
  roots.push(root);
  await write(
    root,
    "apps/ade/package.json",
    `${JSON.stringify({ name: "@lervo/ade", version, engines, private: true }, null, 2)}\n`,
  );
  await write(
    root,
    "apps/ade/src-tauri/tauri.conf.json",
    `${JSON.stringify({ productName: "Lervo", version }, null, 2)}\n`,
  );
  await write(
    root,
    "apps/ade/Cargo.toml",
    `[workspace]\nmembers = ["src-tauri", "session-host", "session-core"]\n\n[workspace.package]\nversion = "${version}"\nedition = "2024"\n`,
  );
  await write(
    root,
    "apps/ade/src-tauri/Cargo.toml",
    `[package]\nname = "lervo-ade"\nversion.workspace = true\n`,
  );
  await write(
    root,
    "apps/ade/session-host/Cargo.toml",
    `[package]\nname = "lervo-session-host"\nversion.workspace = true\n`,
  );
  await write(root, "apps/ade/src-tauri/src/main.rs", "fn main() {}\n");
  await write(root, "apps/ade/session-host/src/main.rs", "fn main() {}\n");
  await write(root, "apps/ade/session-core/Cargo.toml", `[package]\nname = "lervo-session-core"\n`);
  await write(
    root,
    "apps/ade/Cargo.lock",
    `version = 4\n\n[[package]]\nname = "lervo-ade"\nversion = "${version}"\n\n[[package]]\nname = "lervo-session-core"\nversion = "0.0.0"\n\n[[package]]\nname = "lervo-session-host"\nversion = "${version}"\n\n[[package]]\nname = "serde"\nversion = "1.0.228"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`,
  );
  await createReleaseIntent(root, {
    impact: "patch",
    summary: "Correct a CLI behavior that the ADE never touches.",
  });
  return root;
}

const summary = "Show the Lervo mark while the window opens.";
const untagged = { taggedVersions: async () => [] };

describe("ADE release preparation (ADR-0615)", () => {
  it("prepares nothing without an ADE intent", async () => {
    const root = await ade();
    expect(await planAdeRelease(root)).toBeNull();
    expect(await checkAdeRelease(root)).toMatchObject({ valid: true, version: "0.1.0" });
  });

  it("writes the next version everywhere, with notes that name the CLI it needs", async () => {
    const root = await ade();
    await createReleaseIntent(root, { impact: "minor", summary, target: "ade" });
    await createReleaseIntent(root, {
      impact: "patch",
      summary: "Size the agent chooser to the chosen @Name.",
      target: "ade",
    });
    const plan = await planAdeRelease(root, untagged);
    expect(plan).toMatchObject({ current: "0.1.0", version: "0.2.0", impact: "minor" });
    await applyAdeRelease(root, plan);

    const read = async (path) => readFile(resolve(root, path), "utf8");
    expect(JSON.parse(await read("apps/ade/package.json"))).toMatchObject({
      version: "0.2.0",
      engines: { lervo: ">=0.42.0" },
    });
    expect(JSON.parse(await read("apps/ade/src-tauri/tauri.conf.json")).version).toBe("0.2.0");
    expect(await read("apps/ade/Cargo.toml")).toContain('[workspace.package]\nversion = "0.2.0"');
    const lock = await read("apps/ade/Cargo.lock");
    expect(lock).toContain('name = "lervo-ade"\nversion = "0.2.0"');
    expect(lock).toContain('name = "lervo-session-host"\nversion = "0.2.0"');
    expect(lock).toContain('name = "lervo-session-core"\nversion = "0.0.0"');
    expect(lock).toContain('name = "serde"\nversion = "1.0.228"');
    expect(await read(ADE_RELEASE_NOTES)).toBe(
      [
        '<!-- lervo-release package="@lervo/ade" version="0.2.0" schema="1" -->',
        "",
        "Needs the Lervo CLI 0.42.0 or later.",
        "",
        "## What's changed",
        "",
        `- ${summary}`,
        "- Size the agent chooser to the chosen `@Name`.",
        "",
      ].join("\n"),
    );
    expect(await loadReleaseIntents(root, "ade")).toEqual([]);
    // The CLI's pending intent stays for the CLI's own preparation.
    expect(await loadReleaseIntents(root)).toHaveLength(1);
    expect(await checkAdeRelease(root)).toMatchObject({
      valid: true,
      version: "0.2.0",
      pending: 0,
    });
  });

  it("never prepares a version an ade-v tag already published (ADR-0788)", async () => {
    const root = await ade();
    await createReleaseIntent(root, { impact: "patch", summary, target: "ade" });
    // A candidate tagged ade-v0.2.0 before its merge: main still names 0.1.0.
    for (const tagged of [["0.2.0"], ["0.1.1"], ["0.1.1", "0.10.0"]])
      await expect(
        planAdeRelease(root, { taggedVersions: async () => tagged }),
      ).rejects.toMatchObject({ code: "ade_version_already_tagged" });
    // Versions compare as numbers, and only a version above the highest tag is prepared.
    expect(
      await planAdeRelease(root, { taggedVersions: async () => ["0.1.0", "0.0.9"] }),
    ).toMatchObject({ version: "0.1.1" });
    // 0.9.1 sorts above 0.10.0 as text, and the first tag is not the highest in either order.
    const nine = await ade("0.9.0");
    await createReleaseIntent(nine, { impact: "patch", summary, target: "ade" });
    for (const tagged of [
      ["0.9.0", "0.10.0"],
      ["0.10.0", "0.9.0"],
    ])
      await expect(
        planAdeRelease(nine, { taggedVersions: async () => tagged }),
      ).rejects.toMatchObject({ code: "ade_version_already_tagged" });
    await expect(
      planAdeRelease(root, {
        taggedVersions: async () => {
          throw new Error("origin unreadable");
        },
      }),
    ).rejects.toThrow("origin unreadable");
    // Only `ade-v` tags are ADE versions; a CLI tag or a suffixed tag is not.
    expect(
      adeTaggedVersions(
        [
          "1111111111111111111111111111111111111111\trefs/tags/ade-v0.4.0",
          "2222222222222222222222222222222222222222\trefs/tags/v0.95.1",
          "3333333333333333333333333333333333333333\trefs/tags/ade-v0.5.0-rc.1",
          "4444444444444444444444444444444444444444\trefs/tags/ade-v0.3.2",
        ].join("\n"),
      ),
    ).toEqual(["0.4.0", "0.3.2"]);
  });

  it("refuses to prepare when versions disagree or the needed CLI is not named", async () => {
    const mismatched = await ade();
    await write(
      mismatched,
      "apps/ade/src-tauri/tauri.conf.json",
      `${JSON.stringify({ version: "0.1.1" })}\n`,
    );
    await createReleaseIntent(mismatched, { impact: "patch", summary, target: "ade" });
    await expect(planAdeRelease(mismatched)).rejects.toMatchObject({
      code: "ade_version_mismatch",
    });
    expect((await checkAdeRelease(mismatched)).diagnostics).toEqual([
      "ade_version_mismatch: apps/ade/src-tauri/tauri.conf.json",
    ]);

    const unnamed = await ade("0.1.0", {});
    await createReleaseIntent(unnamed, { impact: "patch", summary, target: "ade" });
    await expect(planAdeRelease(unnamed)).rejects.toMatchObject({
      code: "ade_minimum_cli_missing",
    });
  });

  it("stays valid when a library lands while a release is being prepared", async () => {
    const root = await ade();
    await createReleaseIntent(root, { impact: "patch", summary, target: "ade" });
    await applyAdeRelease(root, await planAdeRelease(root, untagged));
    // The library was written against 0.1.0 and merged first; the release never saw it.
    const change = async (path, from, to) =>
      write(root, path, (await readFile(resolve(root, path), "utf8")).replace(from, to));
    await change("apps/ade/Cargo.toml", '"session-core"]', '"session-core", "bounded-log"]');
    await write(root, "apps/ade/bounded-log/Cargo.toml", `[package]\nname = "lervo-bounded-log"\n`);
    await change(
      "apps/ade/Cargo.lock",
      "version = 4\n",
      'version = 4\n\n[[package]]\nname = "lervo-bounded-log"\nversion = "0.0.0"\n',
    );
    expect(await checkAdeRelease(root)).toMatchObject({ valid: true, version: "0.1.1" });
  });

  it("refuses a library that names a version and a program that does not inherit one", async () => {
    for (const version of ["version.workspace = true", 'version = "0.1.0"']) {
      const library = await ade();
      const path = "apps/ade/session-core/Cargo.toml";
      await write(library, path, `[package]\nname = "lervo-session-core"\n${version}\n`);
      expect((await checkAdeRelease(library)).diagnostics).toEqual([
        `ade_version_mismatch: ${path}`,
      ]);
    }
    const program = await ade();
    const path = "apps/ade/session-host/Cargo.toml";
    await write(program, path, `[package]\nname = "lervo-session-host"\nversion = "0.1.0"\n`);
    expect((await checkAdeRelease(program)).diagnostics).toEqual([`ade_version_mismatch: ${path}`]);
  });

  it("reports the check as data with --json, and still fails when files disagree", async () => {
    const root = await ade();
    await createReleaseIntent(root, { impact: "minor", summary, target: "ade" });
    const check = () => {
      const run = spawnSync(process.execPath, [checkCommand, "--json", root], { encoding: "utf8" });
      return { status: run.status, report: JSON.parse(run.stdout) };
    };
    expect(check()).toEqual({
      status: 0,
      report: { valid: true, version: "0.1.0", pending: 1, diagnostics: [] },
    });
    await write(root, "apps/ade/src-tauri/tauri.conf.json", '{ "version": "0.0.9" }\n');
    expect(check()).toMatchObject({
      status: 1,
      report: {
        valid: false,
        diagnostics: ["ade_version_mismatch: apps/ade/src-tauri/tauri.conf.json"],
      },
    });
  });

  it("tags a prepared release once, and never while intents are pending", async () => {
    const root = await ade();
    const none = async () => false;
    expect(await planAdeTag(root, none)).toMatchObject({
      tag: null,
      reason: "ade_release_notes_missing",
    });
    await createReleaseIntent(root, { impact: "minor", summary, target: "ade" });
    await applyAdeRelease(root, await planAdeRelease(root, untagged));
    expect(await planAdeTag(root, none)).toMatchObject({
      tag: "ade-v0.2.0",
      message: "Lervo ADE 0.2.0",
    });
    expect(await planAdeTag(root, async (tag) => tag === "ade-v0.2.0")).toMatchObject({
      tag: null,
      reason: "ade_release_tagged",
    });
    await createReleaseIntent(root, {
      impact: "patch",
      summary: "Size the agent chooser to the chosen @Name.",
      target: "ade",
    });
    expect(await planAdeTag(root, none)).toMatchObject({
      tag: null,
      reason: "ade_release_intent_pending",
    });
  });
});
