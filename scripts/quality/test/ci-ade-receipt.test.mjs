import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const script = (name) => resolve(import.meta.dirname, "..", name);

let scratch;
beforeEach(async () => {
  scratch = await mkdtemp(resolve(tmpdir(), "lervo-ci-ade-receipt-"));
});
afterEach(() => rm(scratch, { recursive: true, force: true }));

/** The receipts one run writes, by component, when its ADE jobs passed. */
async function receipts(plan) {
  const passed = { result: "success" };
  const jobs = {
    plan: { outputs: { testSelection: "affected", adeDigest: "e".repeat(64), ...plan } },
    "release-artifacts": { result: "skipped" },
    test: passed,
    distribution: { result: "skipped" },
    ade: passed,
    "ade-browser": passed,
  };
  execFileSync(process.execPath, [script("ci-receipt.mjs"), scratch], {
    env: { ...process.env, CI_JOBS: JSON.stringify(jobs), GITHUB_RUN_ID: "7" },
  });
  return readdir(scratch);
}

it("writes an ADE receipt for a run that ran the ADE jobs", async () => {
  expect(await receipts({ reuseAde: "" })).toEqual(["ade.json"]);
  const receipt = JSON.parse(await readFile(resolve(scratch, "ade.json"), "utf8"));
  expect(receipt).toMatchObject({ component: "ade", digest: "e".repeat(64), runId: "7" });
});

it("writes none for a run whose ADE jobs passed by naming an earlier run", async () => {
  expect(await receipts({ reuseAde: "5" })).toEqual([]);
});

/** The artifact names one plan asks GitHub for; the `gh` it finds records them and has none. */
async function askedFor(adeRequired) {
  const asked = resolve(scratch, "asked");
  const gh = resolve(scratch, "gh");
  await writeFile(asked, "");
  await writeFile(gh, '#!/bin/sh\necho "$2" >> "$ASKED"\necho \'{"artifacts":[]}\'\n');
  await chmod(gh, 0o755);
  const { status, stderr } = spawnSync(process.execPath, [script("ci-reuse.mjs")], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${scratch}${delimiter}${process.env.PATH}`,
      ASKED: asked,
      COVERAGE: "full",
      DISTRIBUTION_REQUIRED: "false",
      ADE_REQUIRED: adeRequired,
      RELEASE_METADATA: "exact",
      GITHUB_EVENT_NAME: "push",
      GITHUB_REPOSITORY: "o/r",
      GITHUB_OUTPUT: resolve(scratch, "output"),
    },
  });
  expect(stderr).toBe("");
  expect(status).toBe(0);
  return [...(await readFile(asked, "utf8")).matchAll(/name=lervo-ci-([a-z]+)-/gu)].map(
    ([, component]) => component,
  );
}

it("looks for an earlier ADE verdict only when the plan verifies the ADE", async () => {
  expect(await askedFor("true")).toEqual(["tests", "ade"]);
  expect(await askedFor("false")).toEqual(["tests"]);
});
