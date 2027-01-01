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

/**
 * The receipts one run writes, by component, when its ADE jobs passed; `event` is the run's own
 * environment. The step's outputs end up in `outputs`.
 */
let outputs;
async function receipts(plan, event = {}, ade = {}) {
  const passed = { result: "success" };
  const jobs = {
    plan: { outputs: { testSelection: "affected", adeDigest: "e".repeat(64), ...plan } },
    "release-artifacts": { result: "skipped" },
    test: passed,
    distribution: { result: "skipped" },
    ade: { ...passed, ...ade },
    "ade-browser": passed,
  };
  const written = resolve(scratch, "receipts");
  const output = resolve(scratch, "output");
  await writeFile(output, "");
  execFileSync(process.execPath, [script("ci-receipt.mjs"), written], {
    env: {
      PATH: process.env.PATH,
      CI_JOBS: JSON.stringify(jobs),
      GITHUB_RUN_ID: "7",
      GITHUB_OUTPUT: output,
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_REF: "refs/pull/1/merge",
      GITHUB_HEAD_REF: "haru/some-fix",
      ...event,
    },
  });
  outputs = await readFile(output, "utf8");
  return readdir(written);
}

it("writes an ADE receipt for a run that ran the ADE jobs", async () => {
  expect(await receipts({ reuseAde: "" })).toEqual(["ade.json"]);
  const receipt = JSON.parse(await readFile(resolve(scratch, "receipts/ade.json"), "utf8"));
  expect(receipt).toMatchObject({ component: "ade", digest: "e".repeat(64), runId: "7" });
});

it("writes none for a run whose ADE jobs passed by naming an earlier run", async () => {
  expect(await receipts({ reuseAde: "5" })).toEqual([]);
});

it("writes none for a run that let an advisory stand (ADR-1216)", async () => {
  const open = { outputs: { advisories: "open" } };
  expect(await receipts({ reuseAde: "" }, {}, open)).toEqual([]);
  expect(await receipts({ reuseAde: "" }, {}, { outputs: {} })).toEqual(["ade.json"]);
});

it("leaves the pass of a landing, and of the whole suite on main, for later pushes", async () => {
  const reused = { reuseAde: "5", tree: "f".repeat(40) };
  const landing = {
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/landing/12-abc",
    GITHUB_HEAD_REF: "",
  };
  expect(await receipts(reused, landing)).toEqual(["landing.json"]);
  expect(outputs).toBe("landing=true\nwhole=false\n");
  const pushed = {
    GITHUB_EVENT_NAME: "push",
    GITHUB_REF: "refs/heads/main",
    GITHUB_HEAD_REF: "",
  };
  // An affected selection, or tests taken from an earlier run, are no whole run.
  for (const plan of [reused, { ...reused, testSelection: "full", reuseTests: "6" }]) {
    await receipts(plan, pushed);
    expect(outputs).toBe("landing=false\nwhole=false\n");
  }
  const whole = { ...reused, testSelection: "full", testDigest: "d".repeat(64) };
  expect(await receipts(whole, pushed)).toContain("whole.json");
  expect(outputs).toBe("landing=false\nwhole=true\n");
  // A dispatched check of `main` counts as a push's (ADR-1192); one of another branch does not.
  const dispatched = { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_HEAD_REF: "" };
  for (const [ref, expected] of [
    ["refs/heads/main", "landing=false\nwhole=true\n"],
    ["refs/heads/topic", "landing=false\nwhole=false\n"],
  ]) {
    await receipts(whole, { ...dispatched, GITHUB_REF: ref });
    expect(outputs).toBe(expected);
  }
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
