import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";

import { computeCiContentDigests } from "./lib/ci-content-digest.mjs";
import {
  ciBuildComponent,
  ciReuseArtifactName,
  createReuseLookup,
  findReusableRun,
  planCiReuse,
} from "./lib/ci-reuse-receipts.mjs";

const repository = process.env.GITHUB_REPOSITORY;
const digests = computeCiContentDigests({
  repositoryRoot: resolve(import.meta.dirname, "../.."),
  revision: "HEAD",
});
const lookup = createReuseLookup();
const reuse = planCiReuse({
  coverage: process.env.COVERAGE,
  distributionRequired: process.env.DISTRIBUTION_REQUIRED === "true",
  adeRequired: process.env.ADE_REQUIRED === "true",
  digests,
  eventName: process.env.GITHUB_EVENT_NAME,
  releaseMetadata: process.env.RELEASE_METADATA,
  find: (component, digest) =>
    findReusableRun({ repository, component, digest, request: lookup.read }),
});
// A lookup GitHub refused runs everything, as no reuse would; the annotation says it was not a
// missing receipt.
if (lookup.refused.length > 0)
  process.stdout.write(
    `::warning title=CI reuse lookup::GitHub refused ${lookup.refused.length} reuse lookup requests; this run verifies everything itself.\n`,
  );
const outputs = {
  tree: digests.tree,
  testDigest: digests.tests,
  adeDigest: digests.ade,
  buildReceipt: ciReuseArtifactName(ciBuildComponent(process.env.RELEASE_METADATA), digests.tree),
  reuseQuality: String(reuse.quality),
  reuseBuild: reuse.build ?? "",
  reuseTests: reuse.tests ?? "",
  reuseDistribution: reuse.distribution ?? "",
  reuseAde: reuse.ade ?? "",
  reuseLookup: lookup.outcome(),
};
await appendFile(
  process.env.GITHUB_OUTPUT,
  Object.entries(outputs)
    .map(([key, value]) => `${key}=${value}\n`)
    .join(""),
);
process.stdout.write(`${JSON.stringify(outputs)}\n`);
