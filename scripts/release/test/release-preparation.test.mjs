import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  applyReleasePreparation,
  cliTaggedVersions,
  createReleasePreparationPlan,
  nextCliVersion,
  remoteTaggedVersions,
} from "../lib/release-preparation.mjs";
import { releaseDigest } from "../lib/release-intent.mjs";

const execFile = promisify(execFileCallback);
const git = (cwd, ...args) =>
  execFile(
    "git",
    [
      "-c",
      "user.name=Release Test",
      "-c",
      "user.email=release-test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "tag.gpgsign=false",
      ...args,
    ],
    { cwd },
  );

/** A bare origin holding a lightweight and an annotated CLI tag, an ADE tag, and a suffixed one. */
async function taggedOrigin() {
  const origin = await mkdtemp(resolve(tmpdir(), "lervo-release-origin-"));
  const seed = await mkdtemp(resolve(tmpdir(), "lervo-release-seed-"));
  roots.push(origin, seed);
  await git(origin, "init", "--quiet", "--bare");
  await git(seed, "init", "--quiet");
  await git(seed, "commit", "--quiet", "--allow-empty", "-m", "seed");
  await git(seed, "tag", "v0.1.1");
  await git(seed, "tag", "--annotate", "v0.2.0", "-m", "v0.2.0");
  await git(seed, "tag", "ade-v0.9.0");
  await git(seed, "tag", "v0.3.0-rc.1");
  await git(seed, "push", "--quiet", origin, "--tags");
  return origin;
}

async function withOrigin(root, origin) {
  await git(root, "init", "--quiet");
  await git(root, "remote", "add", "origin", origin);
  return root;
}

const roots = [];
// No test fixture has a remote; each names the CLI versions tagged there.
const untagged = async () => [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

async function fixture(intents) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-release-preparation-"));
  roots.push(root);
  await mkdir(resolve(root, "apps/cli"), { recursive: true });
  await mkdir(resolve(root, ".changes"), { recursive: true });
  await writeFile(
    resolve(root, "apps/cli/package.json"),
    `${JSON.stringify({ name: "@lervo/cli", version: "0.1.0", private: false }, null, 2)}\n`,
  );
  await writeFile(
    resolve(root, "apps/cli/release-artifact-manifest.json"),
    `${JSON.stringify({ artifact: { version: "0.1.0" } }, null, 2)}\n`,
  );
  await writeFile(
    resolve(root, "apps/cli/release-sbom.cdx.json"),
    `${JSON.stringify({ metadata: { component: { version: "0.1.0" } } }, null, 2)}\n`,
  );
  await writeFile(resolve(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  for (const intent of intents) {
    const id = `relint_${releaseDigest({
      package: "@lervo/cli",
      impact: intent.impact,
      summary: intent.summary,
    }).slice("sha256:".length, "sha256:".length + 24)}`;
    await writeFile(
      resolve(root, `.changes/${id}.yaml`),
      `schemaVersion: 1\nintentId: ${id}\npackage: "@lervo/cli"\nimpact: ${intent.impact}\nsummary: ${intent.summary}\n`,
    );
  }
  return root;
}

describe("CLI release preparation", () => {
  it("applies the documented pre-1.0 compatibility policy", () => {
    expect(nextCliVersion("0.1.0", "patch")).toBe("0.1.1");
    expect(nextCliVersion("0.1.0", "minor")).toBe("0.2.0");
    expect(nextCliVersion("0.1.0", "major")).toBe("0.2.0");
    expect(nextCliVersion("1.2.3", "major")).toBe("2.0.0");
  });

  it("aggregates exact intent deterministically and uses only the public CLI version", async () => {
    const root = await fixture([
      { impact: "patch", summary: "Correct bounded diagnostic output for release users." },
      {
        impact: "major",
        summary: "Change the public command contract with reviewed migration guidance.",
      },
    ]);
    const input = {
      repositoryRoot: root,
      sourceRevision: "a".repeat(40),
      taggedVersions: untagged,
    };
    const first = await createReleasePreparationPlan(input);
    const second = await createReleasePreparationPlan(input);
    expect(second.planId).toBe(first.planId);
    expect(first).toMatchObject({ currentVersion: "0.1.0", nextVersion: "0.2.0", impact: "major" });
    expect(first.intentIds).toHaveLength(2);
    expect(first.authority).toMatchObject({ tag: false, npmPublication: false });

    const additional = {
      package: "@lervo/cli",
      impact: "minor",
      summary: "Add another reviewed CLI capability to the same release pull request.",
    };
    const additionalId = `relint_${releaseDigest(additional).slice(
      "sha256:".length,
      "sha256:".length + 24,
    )}`;
    await writeFile(
      resolve(root, `.changes/${additionalId}.yaml`),
      `schemaVersion: 1\nintentId: ${additionalId}\npackage: "${additional.package}"\nimpact: ${additional.impact}\nsummary: ${additional.summary}\n`,
    );
    const updated = await createReleasePreparationPlan(input);
    expect(updated.planId).not.toBe(first.planId);
    expect(updated.intentIds).toHaveLength(3);
    expect(updated.nextVersion).toBe("0.2.0");
  });

  it("refuses a version whose tag a pinned candidate already took (ADR-0767)", async () => {
    const root = await fixture([
      { impact: "patch", summary: "Correct a release that a pinned candidate already tagged." },
    ]);
    const asked = [];
    const taggedVersions = async (repositoryRoot) => {
      asked.push(repositoryRoot);
      return ["0.0.9", "0.1.1", "0.1.0"];
    };
    await expect(
      createReleasePreparationPlan({
        repositoryRoot: root,
        sourceRevision: "f".repeat(40),
        taggedVersions,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: "release_version_already_tagged" }));
    expect(asked).toEqual([root]);
    // An unread remote never passes as untagged.
    const unreadable = async () => {
      throw new Error("ls-remote failed");
    };
    await expect(
      createReleasePreparationPlan({
        repositoryRoot: root,
        sourceRevision: "f".repeat(40),
        taggedVersions: unreadable,
      }),
    ).rejects.toThrow("ls-remote failed");
  });

  it("reads only CLI release tags from the remote", () => {
    const output = [
      `${"a".repeat(40)}\trefs/tags/v0.94.0`,
      `${"b".repeat(40)}\trefs/tags/ade-v0.99.0`,
      `${"c".repeat(40)}\trefs/tags/v0.95.0-rc.1`,
      `${"d".repeat(40)}\trefs/tags/v0.10.2`,
      "",
    ].join("\n");
    expect(cliTaggedVersions(output)).toEqual(["0.94.0", "0.10.2"]);
  });

  it("reads the tags of the real origin when no reader is given (ADR-0767)", async () => {
    // pli_f6490271: every other test passes its own reader, so the default one the release workflow
    // uses ran in none of them.
    const origin = await taggedOrigin();
    const root = await withOrigin(
      await fixture([{ impact: "patch", summary: "Correct a release below a published tag." }]),
      origin,
    );
    expect((await remoteTaggedVersions(root)).sort()).toEqual(["0.1.1", "0.2.0"]);
    await expect(
      createReleasePreparationPlan({ repositoryRoot: root, sourceRevision: "f".repeat(40) }),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: "release_version_already_tagged",
        message: expect.stringContaining("v0.2.0 already exists and v0.1.1 is not above it"),
      }),
    );
  });

  it("throws when the origin cannot be read, and never prepares as untagged", async () => {
    const root = await fixture([
      { impact: "patch", summary: "Correct a release whose remote cannot be read." },
    ]);
    await withOrigin(root, resolve(root, "missing-origin.git"));
    await expect(remoteTaggedVersions(root)).rejects.toThrow(/ls-remote/u);
    await expect(
      createReleasePreparationPlan({ repositoryRoot: root, sourceRevision: "f".repeat(40) }),
    ).rejects.toThrow(/ls-remote/u);
  });

  it("refuses a version below one a pinned candidate already published (ADR-0767)", async () => {
    // pli_f6490271: main names 0.1.0 while a minor candidate published v0.2.0 before it merged; a
    // patch prepared on main would publish 0.1.1 after it, which no host on 0.2.0 ever follows.
    const root = await fixture([
      { impact: "patch", summary: "Correct a release prepared while a newer tag is unmerged." },
    ]);
    const input = { repositoryRoot: root, sourceRevision: "f".repeat(40) };
    await expect(
      createReleasePreparationPlan({ ...input, taggedVersions: async () => ["0.1.0", "0.2.0"] }),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: "release_version_already_tagged",
        message: expect.stringContaining("v0.2.0 already exists and v0.1.1 is not above it"),
      }),
    );
    await expect(
      createReleasePreparationPlan({ ...input, taggedVersions: async () => ["0.0.9", "0.1.0"] }),
    ).resolves.toMatchObject({ nextVersion: "0.1.1" });
    // Versions compare as numbers, not text: as text, "0.2.0" sorts above "0.10.0".
    const minor = await fixture([
      { impact: "minor", summary: "Add a capability while a much newer tag is unmerged." },
    ]);
    await expect(
      createReleasePreparationPlan({
        repositoryRoot: minor,
        sourceRevision: "f".repeat(40),
        taggedVersions: async () => ["0.10.0"],
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: "release_version_already_tagged" }));
  });

  it("replaces one bounded current release note without creating release history files", async () => {
    const root = await fixture([
      { impact: "patch", summary: "Correct deterministic current release notes." },
    ]);
    await writeFile(
      resolve(root, ".changes/current-release.md"),
      '<!-- lervo-release package="@lervo/cli" version="0.1.0" schema="1" -->\n\n## What\'s changed\n\n- Previous release.\n',
    );
    const input = {
      repositoryRoot: root,
      sourceRevision: "e".repeat(40),
      taggedVersions: untagged,
    };
    const first = await createReleasePreparationPlan(input);
    const second = await createReleasePreparationPlan(input);
    expect(second.planId).toBe(first.planId);
    const noteOperation = first.operations.find(
      (operation) => operation.path === ".changes/current-release.md",
    );
    expect(noteOperation).toMatchObject({ action: "update" });
    expect(noteOperation.content).toContain('version="0.1.1"');
    expect(
      first.operations.some((operation) => operation.path.startsWith(".changes/releases/")),
    ).toBe(false);
  });

  it("runs owned generators, consumes intent, and rolls back on generator failure", async () => {
    const root = await fixture([
      { impact: "patch", summary: "Correct exact release preparation behavior for CLI users." },
    ]);
    const plan = await createReleasePreparationPlan({
      repositoryRoot: root,
      sourceRevision: "b".repeat(40),
      taggedVersions: untagged,
    });
    const commands = [];
    const receipt = await applyReleasePreparation({
      plan,
      approval: plan.planId,
      taggedVersions: untagged,
      runOwned: async (command, args) => {
        commands.push([command, ...args].join(" "));
        if (args[0] === "release:manifest:update")
          await writeFile(
            resolve(root, "apps/cli/release-artifact-manifest.json"),
            `${JSON.stringify({ artifact: { version: "0.1.1" } }, null, 2)}\n`,
          );
        if (args[0] === "release:sbom:update")
          await writeFile(
            resolve(root, "apps/cli/release-sbom.cdx.json"),
            `${JSON.stringify({ metadata: { component: { version: "0.1.1" } } }, null, 2)}\n`,
          );
      },
    });
    expect(receipt).toMatchObject({ version: "0.1.1", authority: { npmPublication: false } });
    expect(commands).toEqual([
      "pnpm install --lockfile-only --frozen-lockfile",
      "pnpm build",
      "pnpm release:manifest:update",
      "pnpm release:sbom:update",
    ]);
    await expect(readFile(resolve(root, plan.operations.at(-1).path), "utf8")).rejects.toThrow();
    expect(await readdir(resolve(root, ".changes"))).toEqual(["current-release.md"]);

    const rollbackRoot = await fixture([
      { impact: "minor", summary: "Add a reviewed release workflow for public CLI users." },
    ]);
    const rollbackPlan = await createReleasePreparationPlan({
      repositoryRoot: rollbackRoot,
      sourceRevision: "c".repeat(40),
      taggedVersions: untagged,
    });
    await expect(
      applyReleasePreparation({
        plan: rollbackPlan,
        approval: rollbackPlan.planId,
        taggedVersions: untagged,
        runOwned: () => {
          throw Object.assign(new Error("Command failed"), {
            stderr:
              "release_artifact_file_set_invalid: The CLI archive file set is unexpected.\n[ELIFECYCLE] Command failed with exit code 1.\n",
          });
        },
      }),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: "release_preparation_failed",
        message:
          "Release preparation failed at `pnpm install --lockfile-only --frozen-lockfile` and tracked inputs were restored. Cause: release_artifact_file_set_invalid: The CLI archive file set is unexpected.",
      }),
    );
    expect(
      JSON.parse(await readFile(resolve(rollbackRoot, "apps/cli/package.json"), "utf8")).version,
    ).toBe("0.1.0");

    // pnpm's own script echo on stderr is skipped for the cause the tool printed on stdout.
    await expect(
      applyReleasePreparation({
        plan: rollbackPlan,
        approval: rollbackPlan.planId,
        taggedVersions: untagged,
        runOwned: () => {
          throw Object.assign(new Error("Command failed"), {
            stderr: "$ tsc --build\n",
            stdout: `\u001b[31msrc/a.ts(1,1): error TS2304: Cannot find name 'x'.\u001b[39m\n[ELIFECYCLE] Command failed.\n`,
          });
        },
      }),
    ).rejects.toThrowError(
      expect.objectContaining({
        message: expect.stringMatching(
          /Cause: src\/a\.ts\(1,1\): error TS2304: Cannot find name 'x'\.$/u,
        ),
      }),
    );
    await expect(
      applyReleasePreparation({
        plan: rollbackPlan,
        approval: rollbackPlan.planId,
        taggedVersions: untagged,
        runOwned: () => {
          throw Object.assign(new Error("Command failed"), { stderr: `${"z".repeat(900)}\n` });
        },
      }),
    ).rejects.toThrowError(
      expect.objectContaining({ message: expect.stringMatching(/Cause: z{500}$/u) }),
    );
    expect(
      await readFile(resolve(rollbackRoot, rollbackPlan.operations.at(-1).path), "utf8"),
    ).toContain("impact: minor");
  });

  it("rejects a stale plan without partial apply", async () => {
    const root = await fixture([
      { impact: "patch", summary: "Correct stale release-plan handling for CLI users." },
    ]);
    const plan = await createReleasePreparationPlan({
      repositoryRoot: root,
      sourceRevision: "d".repeat(40),
      taggedVersions: untagged,
    });
    await writeFile(resolve(root, plan.operations.at(-1).path), "changed\n");
    await expect(
      applyReleasePreparation({
        plan,
        approval: plan.planId,
        taggedVersions: untagged,
        runOwned: () => undefined,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: "release_intent_invalid" }));
  });
});
