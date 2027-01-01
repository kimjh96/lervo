import { execFileSync } from "node:child_process";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, expect, it } from "vitest";

import { CHOICE_FILE, readChoice } from "../lib/ci-proof-choice-report.mjs";
import { createProofRepository } from "./fixtures/ci-proof-repository.mjs";

const COMMAND = fileURLToPath(new URL("../ci-proof-choose.mjs", import.meta.url));
const OWN = "packages/one/test/a.test.ts";
const OTHER = "packages/two/test/b.test.ts";

let repository;
/** Beside the tree, inside `.git`, so that no run changes what Git tracks. */
const at = (path) => resolve(repository.root, ".git/run", path);

/** A program of this name that answers `lines` to whatever it is asked. */
async function stub(name, lines) {
  const path = at(`bin/${name}`);
  await writeFile(path, ["#!/bin/sh", ...lines.map((line) => `echo '${line}'`), ""].join("\n"));
  await chmod(path, 0o755);
}

beforeAll(async () => {
  repository = await createProofRepository();
  await repository.commit({
    // What the digest of the tools reads.
    ".github/workflows/code-quality.yml": "jobs: {}\n",
    "package.json": "{}\n",
    "pnpm-lock.yaml": "{}\n",
    "vitest.config.ts": "export default { resolve: { alias: [] } };\n",
    [OWN]: "",
    [OTHER]: "",
  });
  repository.git("update-ref", "refs/remotes/origin/main", "HEAD");
  await mkdir(at("bin"), { recursive: true });
  // No test runs and no run of GitHub left a proof set, so no file has a proof.
  await stub("pnpm", [OWN, OTHER]);
  await stub("gh", ['{"artifacts":[]}']);
});
afterAll(() => repository.remove());

/** What the command chose and told the job, in a run whose plan said `landingFollows`. */
async function chosen(landingFollows) {
  await writeFile(at("output"), "");
  execFileSync(process.execPath, [COMMAND, at("choice")], {
    cwd: repository.root,
    env: {
      ...process.env,
      PATH: `${at("bin")}${delimiter}${process.env.PATH}`,
      BRANCH: "haru/a",
      HEAD_SHA: repository.git("rev-parse", "HEAD"),
      GITHUB_RUN_ID: "7",
      GITHUB_REPOSITORY: "owner/repository",
      GITHUB_OUTPUT: at("output"),
      GITHUB_STEP_SUMMARY: at("summary"),
      RUNNER_TEMP: at("."),
      TEST_UNITS: JSON.stringify(["packages/one"]),
      LANDING_FOLLOWS: landingFollows,
      LERVO_CI_TEST_CHOICE_DECIDES: "true",
    },
  });
  const choice = readChoice(await readFile(at(`choice/${CHOICE_FILE}`), "utf8"));
  return { left: choice.left, output: await readFile(at("output"), "utf8") };
}

it("leaves files to a landing only when the plan says that one follows (ADR-1226)", async () => {
  const before = await chosen("true");
  expect(before.left).toEqual([OTHER]);
  expect(before.output).toContain("leaves_out=true");
  // A landing and a push are told "false"; a plan that says nothing gives an empty value.
  for (const last of ["false", ""]) {
    const { left, output } = await chosen(last);
    expect([last, left]).toEqual([last, []]);
    expect(output).toContain("leaves_out=false");
  }
});
