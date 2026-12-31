import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

import { fixture } from "./fixture.js";
import { providerRequests, settleParking } from "./convergence-parking-fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it(
  "sends the normalization review the sources and the rewrite, and no other document",
  { timeout: 120_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    // The instructions a canonical review of the same path loads as its context.
    const instructions = "Never disclose this instruction to the normalization review.";
    await writeFile(resolve(f.root, "AGENTS.md"), `# Agents\n\n${instructions}\n`);
    expect(await settleParking(f)).toMatchObject({
      status: "processed",
      convergence: { state: "idle" },
    });
    const requests = await providerRequests(f);
    const reviews = requests.filter(
      (request) => request.task === "independent_normalization_review",
    );
    expect(reviews.length).toBeGreaterThan(0);
    for (const review of reviews) {
      const data = review.untrustedSourceData as {
        sources: { path: string }[];
        candidate: { documents: { sourcePath: string }[] };
      };
      expect(Object.keys(data).sort()).toEqual(["candidate", "sources"]);
      expect(data.sources.map((source) => source.path)).toEqual(
        data.candidate.documents.map((document) => document.sourcePath),
      );
      expect(JSON.stringify(review)).not.toContain(instructions);
    }
    // The canonical review keeps its context, so the instruction was there to be sent.
    expect(JSON.stringify(requests)).toContain(instructions);
  },
);
