import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { builtWorkspaceUnneeded } from "../changed-verification/built-workspace-need.mjs";

const scripts = resolve(import.meta.dirname, "..");
const BASE = "0".repeat(40);
const VITEST = dirname(createRequire(import.meta.url).resolve("vitest/package.json"));
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A test that names itself in the output when the shard runs it. */
function fixtureTest(name, source) {
  return [
    'import { it } from "vitest";',
    source === undefined ? "" : `import ${JSON.stringify(source)};`,
    `it("runs", () => console.log("ran ${name}"));`,
    "",
  ].join("\n");
}

/**
 * A checkout with the suite's own scripts, whose `pnpm` records what it was asked and fails a
 * build. The checkout records the base it was made from unless told not to. The change is left
 * uncommitted, or committed in a linked worktree as canonical integration does before it verifies.
 * `withVitest` gives it the real Vitest and two tests, one of which imports the package source.
 */
function workspace(changed, { committed = false, recorded = true, withVitest = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "lervo-built-workspace-"));
  roots.push(root);
  cpSync(scripts, join(root, "scripts/distribution"), { recursive: true });
  let checkout = root;
  const write = (path, content) => {
    mkdirSync(resolve(checkout, path, ".."), { recursive: true });
    writeFileSync(join(checkout, path), content);
  };
  write("docs/guide.md", "before\n");
  write("packages/core/src/index.ts", "export const value = 1;\n");
  if (withVitest) {
    write(".gitignore", "node_modules\n");
    write(
      "vitest.config.mjs",
      'export default { test: { include: ["packages/**/*.test.ts"] } };\n',
    );
    write(
      "packages/core/test/reads-source.test.ts",
      fixtureTest("reads-source", "../src/index.ts"),
    );
    write("packages/core/test/reads-nothing.test.ts", fixtureTest("reads-nothing"));
  }
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      cwd: checkout,
      stdio: ["ignore", "ignore", "pipe"],
    });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base");
  if (committed) {
    const linked = join(root, "candidate");
    git("worktree", "add", "--detach", linked, "HEAD");
    checkout = linked;
  }
  if (recorded) git("update-ref", "refs/worktree/lervo/verification-base", "HEAD");
  write(changed, withVitest ? "export const value = 2;\n" : "after\n");
  if (committed) git("commit", "-qam", "candidate");
  if (withVitest) {
    mkdirSync(join(checkout, "node_modules"));
    symlinkSync(VITEST, join(checkout, "node_modules/vitest"));
  }
  const tools = mkdtempSync(join(tmpdir(), "lervo-built-workspace-tools-"));
  roots.push(tools);
  writeFileSync(join(tools, "pnpm"), "#!/bin/sh\necho asked-pnpm $*\n[ $1 = install ]\n", {
    mode: 0o755,
  });
  return (script, ...args) => {
    try {
      const stdout = execFileSync(
        process.execPath,
        [join(checkout, "scripts/distribution", script), ...args],
        {
          cwd: checkout,
          encoding: "utf8",
          env: { ...process.env, PATH: `${tools}:${process.env.PATH}` },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      return { code: 0, stdout };
    } catch (error) {
      return { code: error.status, stdout: error.stdout };
    }
  };
}

describe("what a change needs from a built workspace", () => {
  it("needs none for documents and Lervo state, as a normalization batch changes", () => {
    expect(
      builtWorkspaceUnneeded({
        base: BASE,
        paths: [
          "AGENTS.md",
          "docs/architecture/data-ownership-and-failure.md",
          ".lervo/knowledge/document-normalizations/x.yaml",
        ],
      }),
    ).toBe(true);
  });

  it("needs one for code, configuration, and Markdown a test may load from a package", () => {
    for (const path of [
      "packages/core/src/index.ts",
      "package.json",
      "docs/data.json",
      ".lervo/verifications/repository.default.v9.yaml",
      "packages/core/README.md",
      "packages/skills/assets/skill.md",
      "scripts/quality/notes.md",
    ])
      expect(builtWorkspaceUnneeded({ base: BASE, paths: ["docs/guide.md", path] }), path).toBe(
        false,
      );
  });

  it("needs one whenever the base is unknown, whatever the paths say", () => {
    for (const paths of [[], ["docs/guide.md"]])
      expect(builtWorkspaceUnneeded({ base: null, paths })).toBe(false);
  });

  it("builds for a code change and not for a document change", () => {
    const script = "prepare-isolated-verification-workspace.mjs";
    const documents = workspace("docs/guide.md")(script);
    expect(documents.code).toBe(0);
    expect(documents.stdout).toContain("build skipped");
    expect(documents.stdout).not.toContain("asked-pnpm");

    const code = workspace("packages/core/src/index.ts")(script);
    expect(code.code).not.toBe(0);
    expect(code.stdout).toContain("asked-pnpm build");
  });

  it("starts no test runner for a document change and still starts one for code", () => {
    const runner = "run-changed-runtime-verification-v8.mjs";
    const documents = workspace("docs/guide.md")(runner, "1/4");
    expect(documents.code).toBe(0);
    expect(JSON.parse(documents.stdout)).toMatchObject({ mode: "unaffected", changedPathCount: 1 });

    // The fixture has no Vitest to resolve, so reaching the runner fails.
    const code = workspace("packages/core/src/index.ts")(runner, "1/4");
    expect(code.code).not.toBe(0);
    expect(JSON.parse(code.stdout).mode).toBe("related");
  });

  it("reads a committed change as the same change", () => {
    const committed = { committed: true };
    const prepare = "prepare-isolated-verification-workspace.mjs";
    const runner = "run-changed-runtime-verification-v8.mjs";
    const typecheck = "run-changed-static-verification.mjs";

    const documents = workspace("docs/guide.md", committed);
    expect(documents(prepare).stdout).toContain("build skipped");
    expect(JSON.parse(documents(runner, "1/4").stdout)).toMatchObject({
      mode: "unaffected",
      changedPathCount: 1,
    });

    const code = workspace("packages/core/src/index.ts", committed);
    expect(code(prepare).stdout).toContain("asked-pnpm build");
    expect(JSON.parse(code(runner, "1/4").stdout)).toMatchObject({
      mode: "related",
      changedPathCount: 1,
    });
    expect(code(typecheck, "typecheck").stdout).toContain('"mode":"full"');
  });

  it("selects the same tests for a committed code change as for the uncommitted one", () => {
    const source = "packages/core/src/index.ts";
    for (const committed of [false, true]) {
      const run = workspace(source, { committed, withVitest: true });
      const shard = run("run-changed-runtime-verification-v8.mjs", "1/4");
      expect(shard.code, shard.stdout).toBe(0);
      expect(shard.stdout, `committed: ${committed}`).toContain("ran reads-source");
      expect(shard.stdout).not.toContain("ran reads-nothing");
    }
  }, 60_000);

  it("builds a committed change whose base was not recorded", () => {
    const unrecorded = workspace("packages/core/src/index.ts", {
      committed: true,
      recorded: false,
    });
    const prepared = unrecorded("prepare-isolated-verification-workspace.mjs");
    expect(prepared.code).not.toBe(0);
    expect(prepared.stdout).toContain("asked-pnpm build");
  });
});
