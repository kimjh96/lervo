import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, it } from "vitest";
import { parse } from "yaml";

const workflows = resolve(import.meta.dirname, "../../../.github/workflows");

/** The checkouts of each job of every workflow, in their order. */
async function checkoutsByJob() {
  const found = [];
  for (const file of (await readdir(workflows)).filter((name) => name.endsWith(".yml"))) {
    const { jobs } = parse(await readFile(join(workflows, file), "utf8"));
    for (const [job, { steps = [] }] of Object.entries(jobs)) {
      const checkouts = steps
        .filter(({ uses }) => uses?.startsWith("actions/checkout@"))
        .map((step) => step.with ?? {});
      found.push({ name: `${file}: ${job}`, checkouts });
    }
  }
  return found;
}

/** `actions/checkout` fetches such a checkout without the contents of files it does not write. */
const lacksContents = (inputs) => "sparse-checkout" in inputs || "filter" in inputs;

const placeOf = ({ path = "." }) => path;

describe("a checkout after a sparse one", () => {
  it("never goes on with the repository that lacks file contents", async () => {
    const jobs = await checkoutsByJob();
    // Without a sparse checkout before another one, this would hold of nothing.
    assert.ok(jobs.some(({ checkouts }) => checkouts.slice(0, -1).some(lacksContents)));
    for (const { name, checkouts } of jobs) {
      const lacking = new Set();
      for (const inputs of checkouts) {
        assert.ok(!lacking.has(placeOf(inputs)), `${name} reuses a repository without contents`);
        if (lacksContents(inputs)) lacking.add(placeOf(inputs));
      }
    }
  });
});
