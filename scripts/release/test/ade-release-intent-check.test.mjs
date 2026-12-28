import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { inspectAdeReleaseIntent } from "../lib/ade-release-intent-check.mjs";
import { createReleaseIntent } from "../lib/release-intent.mjs";

const execFile = promisify(execFileCallback);
const roots = [];

afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

async function git(root, ...args) {
  return (await execFile("git", args, { cwd: root })).stdout.trim();
}

async function write(root, path, content) {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), content);
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

async function commit(root, message) {
  await git(root, "add", "-A");
  await git(root, "commit", "-q", "-m", message);
}

// An ADE that bundles one contract package as a devDependency, which pulls in a run-time
// dependency, next to a package the ADE never bundles.
async function fixture() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-ade-intent-"));
  roots.push(root);
  await write(
    root,
    "apps/ade/package.json",
    json({
      name: "@lervo/ade",
      version: "0.1.0",
      private: true,
      devDependencies: { "@lervo/contract": "workspace:*" },
    }),
  );
  await write(
    root,
    "apps/ade/Cargo.toml",
    '[workspace]\nmembers = ["src-tauri", "session-host"]\n\n[workspace.package]\nversion = "0.1.0"\n',
  );
  await write(root, "apps/ade/src/main.ts", "export const view = 1;\n");
  await write(root, "apps/ade/src-tauri/src/lib.rs", "pub fn shell() {}\n");
  await write(root, "apps/ade/session-host/src/lib.rs", "pub fn host() {}\n");
  await write(root, "apps/ade/session-host/tests/host.rs", "#[test]\nfn host() {}\n");
  await write(root, "apps/ade/test/harness/main.tsx", "export const harness = 1;\n");
  await write(root, "apps/ade/scripts/bundle-app.mjs", "export const bundle = 1;\n");
  await write(
    root,
    "packages/contract/package.json",
    json({ name: "@lervo/contract", dependencies: { "@lervo/tokens": "workspace:*" } }),
  );
  await write(root, "packages/contract/src/index.ts", "export const contract = 1;\n");
  await write(root, "packages/contract/generated/protocol.schema.json", "{}\n");
  await write(root, "packages/tokens/package.json", json({ name: "@lervo/tokens" }));
  await write(root, "packages/tokens/tokens.json", "{}\n");
  await write(root, "packages/other/package.json", json({ name: "@lervo/other" }));
  await write(root, "packages/other/src/index.ts", "export const other = 1;\n");
  await write(
    root,
    ".changes/ade/current-release.md",
    '<!-- lervo-release package="@lervo/ade" version="0.1.0" schema="1" -->\n',
  );
  await git(root, "init", "-q", "--initial-branch=main");
  await git(root, "config", "user.name", "Lervo Test");
  await git(root, "config", "user.email", "lervo-test@example.invalid");
  await commit(root, "test: initialize ADE intent fixture");
  return { root, base: await git(root, "rev-parse", "HEAD") };
}

async function adeIntent(root, summary = "The conversation shows a new quiet line") {
  return (await createReleaseIntent(root, { impact: "patch", summary, target: "ade" })).path;
}

async function inspect(root, base) {
  return inspectAdeReleaseIntent({ repositoryRoot: root, baseRevision: base });
}

describe("ADE release intent check", () => {
  it("refuses an ADE interface change without an ADE intent", async () => {
    const { root, base } = await fixture();
    await write(root, "apps/ade/src/main.ts", "export const view = 2;\n");
    await commit(root, "feat: change the view");

    const report = await inspect(root, base);

    expect(report).toMatchObject({
      valid: false,
      disposition: "blocked",
      behaviorPaths: ["apps/ade/src/main.ts"],
      diagnostics: ["missing_ade_release_intent"],
    });
  });

  it("accepts the same change with a pending ADE intent from the range", async () => {
    const { root, base } = await fixture();
    await write(root, "apps/ade/src/main.ts", "export const view = 2;\n");
    await adeIntent(root);
    await commit(root, "feat: change the view");

    const report = await inspect(root, base);

    expect(report.valid).toBe(true);
    expect(report.disposition).toBe("intent_pending");
    expect(report.intentIds).toHaveLength(1);
  });

  it("does not count a CLI intent for an ADE change", async () => {
    const { root, base } = await fixture();
    await write(root, "apps/ade/src/main.ts", "export const view = 2;\n");
    await createReleaseIntent(root, {
      impact: "patch",
      summary: "A CLI command reads differently",
      target: "cli",
    });
    await commit(root, "feat: change the view");

    expect((await inspect(root, base)).diagnostics).toEqual(["missing_ade_release_intent"]);
  });

  it("does not count an ADE intent pending before the range", async () => {
    const { root } = await fixture();
    await adeIntent(root, "An earlier ADE change shows a line");
    await commit(root, "feat: an earlier ADE change");
    const base = await git(root, "rev-parse", "HEAD");
    await write(root, "apps/ade/src/main.ts", "export const view = 2;\n");
    await commit(root, "feat: change the view");

    expect((await inspect(root, base)).valid).toBe(false);
  });

  it.each([
    ["the shell", "apps/ade/src-tauri/src/lib.rs"],
    ["the session host", "apps/ade/session-host/src/lib.rs"],
    ["the Rust workspace lock", "apps/ade/Cargo.lock"],
    ["a bundled contract package", "packages/contract/src/index.ts"],
    ["a bundled contract's generated schema", "packages/contract/generated/protocol.schema.json"],
    ["a run-time dependency of a bundled package", "packages/tokens/tokens.json"],
  ])("refuses a change to %s without an ADE intent", async (_name, path) => {
    const { root, base } = await fixture();
    await write(root, path, "changed\n");
    await commit(root, "feat: change ADE behavior");

    expect((await inspect(root, base)).behaviorPaths).toEqual([path]);
  });

  it("needs no ADE intent for tests, harnesses, scripts, or unbundled packages", async () => {
    const { root, base } = await fixture();
    for (const path of [
      "apps/ade/session-host/tests/host.rs",
      "apps/ade/session-host/src/host/tests.rs",
      "apps/ade/session-host/src/native/tests.rs",
      "apps/ade/test/harness/main.tsx",
      "apps/ade/scripts/bundle-app.mjs",
      "apps/ade/src/main.test.ts",
      "packages/other/src/index.ts",
      "docs/ade.md",
    ])
      await write(root, path, "changed\n");
    await commit(root, "test: change only what the ADE does not ship");

    const report = await inspect(root, base);

    expect(report).toMatchObject({ valid: true, disposition: "not_required", behaviorPaths: [] });
  });

  it("accepts ADE preparation that consumes an intent pending at the base", async () => {
    const { root } = await fixture();
    const intentPath = await adeIntent(root);
    await write(root, "apps/ade/src/main.ts", "export const view = 2;\n");
    await commit(root, "feat: change the view");
    const base = await git(root, "rev-parse", "HEAD");
    await rm(resolve(root, intentPath));
    await write(root, "apps/ade/Cargo.toml", '[workspace]\nmembers = ["src-tauri"]\n');
    await write(
      root,
      ".changes/ade/current-release.md",
      '<!-- lervo-release package="@lervo/ade" version="0.1.1" schema="1" -->\n',
    );
    await commit(root, "chore(ade): prepare release");

    const report = await inspect(root, base);

    expect(report).toMatchObject({
      valid: true,
      disposition: "release_prepared",
      consumedIntentCount: 1,
    });
  });

  it("does not count an intent withdrawn without preparation", async () => {
    const { root, base } = await fixture();
    const intentPath = await adeIntent(root);
    await write(root, "apps/ade/src/main.ts", "export const view = 2;\n");
    await commit(root, "feat: change the view");
    await rm(resolve(root, intentPath));
    await commit(root, "chore: withdraw the intent");

    const report = await inspect(root, base);

    expect(report).toMatchObject({ valid: false, consumedIntentCount: 0 });
  });

  it("counts every pending ADE intent when there is no base", async () => {
    const { root } = await fixture();
    await adeIntent(root, "An earlier ADE change shows a line");
    await commit(root, "feat: an earlier ADE change");
    await write(root, "apps/ade/src/main.ts", "export const view = 2;\n");

    const report = await inspectAdeReleaseIntent({ repositoryRoot: root });

    expect(report.comparison.baseSource).toBe("worktree");
    expect(report).toMatchObject({ valid: true, disposition: "intent_pending" });
  });

  it("refuses an uncommitted ADE change when there is no base and no intent", async () => {
    const { root } = await fixture();
    await write(root, "apps/ade/src/main.ts", "export const view = 2;\n");

    expect((await inspectAdeReleaseIntent({ repositoryRoot: root })).valid).toBe(false);
  });
});
