import { rm } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";

import { inspectAutonomousKnowledgeStatus } from "../src/status.js";
import { AHEAD, JUDGED, ownWritesFixture } from "./canonical-own-writes-fixture.js";
import { rejectWhen, settleParking } from "./convergence-parking-fixture.js";
import type { fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it(
  "parks a document its own integration rewrote by the bytes that were rejected",
  { timeout: 300_000 },
  async () => {
    const { f } = await ownWritesFixture(fixtures);
    await rejectWhen(
      f,
      `item.sourcePath===${JSON.stringify(JUDGED)}`,
      `data.sources.some(source=>source.path===${JSON.stringify(AHEAD)})`,
    );
    expect(await settleParking(f, 64)).toMatchObject({
      status: "processed",
      convergence: { state: "attention_required", reason: "knowledge_sources_parked" },
    });
    expect(
      (await inspectAutonomousKnowledgeStatus(f.storage)).parked?.sources.map(({ stage, path }) => [
        stage,
        path,
      ]),
    ).toEqual([
      ["canonical", AHEAD],
      ["normalization", JUDGED],
    ]);
  },
);
