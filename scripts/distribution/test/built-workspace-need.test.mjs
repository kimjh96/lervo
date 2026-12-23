import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { builtWorkspaceUnneeded } from "../changed-verification/built-workspace-need.mjs";

const scripts = resolve(import.meta.dirname, "..");
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A primary checkout with the suite's own scripts, whose `pnpm` only records that it was asked. */
function workspace(changed) {
  const root = mkdtempSync(join(tmpdir(), "lervo-built-workspace-"));
  roots.push(root);
  cpSync(scripts, join(root, "scripts/distribution"), { recursive: true });
  const write = (path, content) => {
    mkdirSync(resolve(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  write("docs/guide.md", "before\n");
  write("packages/core/src/index.ts", "export const value = 1;\n");
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      cwd: root,
    });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base");
  write(changed, "after\n");
  const tools = mkdtempSync(join(tmpdir(), "lervo-built-workspace-tools-"));
  roots.push(tools);
  writeFileSync(join(tools, "pnpm"), "#!/bin/sh\necho asked-pnpm $*\nexit 7\n", { mode: 0o755 });
  return (script, ...args) => {
    try {
      const stdout = execFileSync(
        process.execPath,
        [join(root, "scripts/distribution", script), ...args],
        {
          cwd: root,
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
      builtWorkspaceUnneeded([
        "AGENTS.md",
        "docs/architecture/data-ownership-and-failure.md",
        ".lervo/knowledge/document-normalizations/x.yaml",
      ]),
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
      expect(builtWorkspaceUnneeded(["docs/guide.md", path]), path).toBe(false);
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
});
