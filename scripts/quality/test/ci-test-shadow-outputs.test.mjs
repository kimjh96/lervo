import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const repositoryRoot = resolve(import.meta.dirname, "../../..");

describe("where the shadow's outputs go", () => {
  let directory;
  beforeEach(async () => {
    directory = await mkdtemp(resolve(tmpdir(), "lervo-ci-shadow-outputs-"));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("names every directory the job uploads, also when the comparison fails", async () => {
    const outputFile = resolve(directory, "github-output");
    const printed = execFileSync(
      process.execPath,
      ["scripts/quality/ci-test-shadow.mjs", resolve(directory, "none"), resolve(directory, "out")],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        env: { PATH: process.env.PATH, GITHUB_OUTPUT: outputFile },
      },
    );
    expect(printed).toContain("CI test shadow report not written");
    const named = (await readFile(outputFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => line.slice(0, line.indexOf("=")));

    const workflow = parse(
      await readFile(resolve(repositoryRoot, ".github/workflows/code-quality.yml"), "utf8"),
    );
    const uploads = workflow.jobs["test-shadow"].steps.filter(({ uses }) =>
      uses?.startsWith("actions/upload-artifact@"),
    );
    expect(uploads.map((step) => step.with.path)).toEqual(
      named.map((name) => `\${{ steps.shadow.outputs.${name} }}`),
    );
    expect(uploads.map((step) => step.if)).toEqual(
      named.map((name) => `always() && steps.shadow.outputs.${name} != ''`),
    );
  });
});
