// ADR-1161, end to end: a full backlog costs no model call, holds nothing else, and lets go.
import { appendFile, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { inspectConfiguredDocumentNormalization } from "@lervo/repository-knowledge";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { inspectAutonomousKnowledgeStatus } from "../src/status.js";
import {
  providerRequests,
  runParkingWorker,
  settleParking,
} from "./convergence-parking-fixture.js";
import { fixture } from "./fixture.js";

/** What the store would answer; this fixture's repository keeps its own knowledge. */
const store = vi.hoisted(() => ({ unshown: 0, failure: null as Error | null }));
const LIMIT = 20;
vi.mock("../src/normalization-backlog.js", async (load) => {
  const actual = await load<typeof import("../src/normalization-backlog.js")>();
  const readNormalizationBacklog = async () => {
    if (store.failure !== null) throw store.failure;
    return { unshownProposals: store.unshown, limit: LIMIT };
  };
  return {
    ...actual,
    readNormalizationBacklog,
    withNormalizationBacklog: (_storage: unknown, status: never) =>
      actual.withNormalizationBacklog(_storage as never, status, readNormalizationBacklog),
  };
});

beforeEach(() => {
  store.unshown = 0;
  store.failure = null;
});

async function changedRepository() {
  // `src/runtime.ts` holds a requirement that belongs in `docs/specs/runtime.md`.
  const f = await fixture(true, true);
  onTestFinished(async () => {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await appendFile(resolve(f.root, "src/runtime.ts"), "// Changed, so it is assessed.\n");
  await writeFile(resolve(f.root, "docs/specs/z.md"), "# Z\n\nKeep this local contract.\n");
  return f;
}
type Repository = Awaited<ReturnType<typeof changedRepository>>;

/** The provider calls that made or reviewed a normalization, and those that did other work. */
async function calls(f: Repository) {
  const requests = await providerRequests(f);
  const normalization = requests.filter(
    ({ envelope, task }) => envelope !== undefined || task === "independent_normalization_review",
  ).length;
  return { normalization, other: requests.length - normalization };
}

/** Runs the worker until normalization is all that is left and waits. */
async function untilPaced(f: Repository) {
  for (let cycle = 0; cycle < 16; cycle++) {
    const { convergence } = (await runParkingWorker(f)) as { convergence: { reason?: string } };
    if (convergence.reason === "knowledge_normalization_backlog_full") return convergence;
  }
  throw new Error("the obligation never waited for the backlog");
}

it("makes and reviews nothing while the backlog is full, and goes on once it has room", async () => {
  const f = await changedRepository();
  store.unshown = LIMIT;
  expect(await untilPaced(f)).toMatchObject({ state: "waiting_authority" });
  const paced = await calls(f);
  expect(paced.normalization).toBe(0);
  // The assessment ran all the same, and what it found was integrated.
  expect(paced.other).toBeGreaterThan(0);
  expect(await readFile(resolve(f.root, "docs/specs/runtime.md"), "utf8")).toContain(
    "Background model calls are limited to two per host.",
  );
  const { pendingDocuments } = await inspectConfiguredDocumentNormalization({
    repositoryRoot: f.root,
  });
  expect(pendingDocuments).toContain("docs/specs/z.md");
  expect((await inspectAutonomousKnowledgeStatus(f.storage)).normalizationBacklog).toEqual({
    state: "full",
    waitingDocuments: expect.any(Number),
    unshownProposals: LIMIT,
    limit: LIMIT,
  });
  // Waiting costs nothing either.
  await runParkingWorker(f);
  expect(await calls(f)).toEqual(paced);

  store.unshown = LIMIT - 1;
  expect(await settleParking(f)).toMatchObject({
    convergence: { state: "idle", lastVerifiedCurrency: expect.any(Object) },
  });
  expect((await calls(f)).normalization).toBeGreaterThan(0);
  expect(
    (await inspectConfiguredDocumentNormalization({ repositoryRoot: f.root })).pendingDocuments,
  ).toEqual([]);
}, 300_000);

it("says it could not read the backlog, and never takes that for an empty one", async () => {
  const f = await changedRepository();
  store.unshown = LIMIT;
  await untilPaced(f);
  store.failure = Object.assign(new Error("locked"), { code: "SQLITE_BUSY" });
  expect((await inspectAutonomousKnowledgeStatus(f.storage)).normalizationBacklog).toEqual({
    state: "unread",
    waitingDocuments: expect.any(Number),
    code: "SQLITE_BUSY",
  });
  // The wait goes on; it neither ends in a failure nor lets the documents through.
  expect(await untilPaced(f)).toMatchObject({ state: "waiting_authority" });
  expect((await calls(f)).normalization).toBe(0);
}, 300_000);
