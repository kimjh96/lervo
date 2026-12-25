// ADR-0958, end to end: assessed documents are normalized before the last source is assessed.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { inspectConfiguredDocumentNormalization } from "@lervo/repository-knowledge";
import { expect, it, onTestFinished } from "vitest";

import { CONVERGENCE_DELEGATION_PATH } from "../src/delegation-contract.js";
import { convergenceDelegationPlanHash } from "../src/delegation.js";
import { providerRequests, settleParking } from "./convergence-parking-fixture.js";
import { fixture } from "./fixture.js";

const CHANGED = "docs/specs/z.md";

it("normalizes between canonical worksets, never before a document's own assessment", async () => {
  const f = await fixture(true);
  onTestFinished(async () => {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await mkdir(resolve(f.root, "src"));
  for (const name of ["one", "two", "three"])
    await writeFile(resolve(f.root, "src", `${name}.ts`), `export const ${name} = "${name}";\n`);
  // Changed, so it is assessed itself; the committed runtime document only waits for normalization.
  await writeFile(resolve(f.root, CHANGED), "# Z\n\nKeep this local contract.\n");
  const { review, ...previous } = f.delegation!;
  const plan = {
    ...previous,
    resourceCeilings: { ...previous.resourceCeilings, maximumDocuments: 2 },
  };
  await writeFile(
    resolve(f.root, CONVERGENCE_DELEGATION_PATH),
    JSON.stringify({
      ...plan,
      review: { ...review, planHash: convergenceDelegationPlanHash(plan) },
    }),
  );
  expect(await settleParking(f)).toMatchObject({
    convergence: { state: "idle", lastVerifiedCurrency: expect.any(Object) },
  });
  const calls = (await providerRequests(f)).flatMap((request) => {
    if (request.envelope !== undefined)
      return [{ kind: "normalize", paths: request.envelope.documents.map(({ path }) => path) }];
    if (request.task !== "canonical_baseline_assessment") return [];
    const sources = request.untrustedSourceData!.sources as { path: string }[];
    return [{ kind: "assess", paths: sources.map(({ path }) => path) }];
  });
  const order = calls.map(({ kind }) => kind);
  expect(order.indexOf("normalize")).toBeGreaterThan(-1);
  expect(order.indexOf("normalize")).toBeLessThan(order.lastIndexOf("assess"));
  // Every source was assessed once, and the changed document before its own rewrite.
  const assessed = calls.flatMap(({ kind, paths }) => (kind === "assess" ? paths : []));
  expect(assessed.toSorted()).toEqual([CHANGED, "src/one.ts", "src/three.ts", "src/two.ts"]);
  const first = (kind: string) =>
    calls.findIndex((call) => call.kind === kind && call.paths.includes(CHANGED));
  expect(first("normalize")).toBeGreaterThan(first("assess"));
  expect(
    (await inspectConfiguredDocumentNormalization({ repositoryRoot: f.root })).pendingDocuments,
  ).toEqual([]);
}, 300_000);
