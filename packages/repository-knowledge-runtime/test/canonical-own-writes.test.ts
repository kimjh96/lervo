import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

import {
  AHEAD,
  GUIDE,
  JUDGED,
  MANIFEST,
  ownWritesFixture,
} from "./canonical-own-writes-fixture.js";
import { providerRequests, settleParking } from "./convergence-parking-fixture.js";
import type { fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** The bytes each source was assessed with, in call order. */
async function assessed(f: Awaited<ReturnType<typeof fixture>>, path: string) {
  return (await providerRequests(f))
    .filter((request) => request.task === "canonical_baseline_assessment")
    .flatMap(
      (request) => request.untrustedSourceData!.sources as { path: string; content: string }[],
    )
    .filter((source) => source.path === path)
    .map((source) => source.content);
}

it(
  "assesses a document its own integration rewrote with the present bytes and reaches currency",
  { timeout: 300_000 },
  async () => {
    const { f, contents } = await ownWritesFixture(fixtures);
    expect(await settleParking(f, 48)).toMatchObject({
      status: "processed",
      convergence: { state: "idle", lastVerifiedCurrency: expect.any(Object) },
    });
    expect(await assessed(f, AHEAD)).toEqual([`${contents[AHEAD]}\nWritten for ${JUDGED}.\n`]);
    // A document judged before its own later rewrite is not judged again.
    expect(await assessed(f, JUDGED)).toEqual([contents[JUDGED]]);
    expect(await readFile(resolve(f.root, JUDGED), "utf8")).toContain("Written for");
    const manifestFacts = (await providerRequests(f))
      .filter((request) => request.task === "canonical_baseline_assessment")
      .flatMap(
        (request) =>
          request.untrustedSourceData!.sourceFacts as {
            path: string;
            archivedReadme?: { content: string; matchesManifest: boolean };
          }[],
      )
      .filter((fact) => fact.path === MANIFEST);
    expect(manifestFacts.map((fact) => fact.archivedReadme)).toEqual([
      expect.objectContaining({
        content: await readFile(resolve(f.root, GUIDE), "utf8"),
        matchesManifest: false,
      }),
    ]);
  },
);
