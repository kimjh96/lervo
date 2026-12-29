// A checkout the host resident opens at the current schema but whose resident fails to start: the
// opened storage is closed on each failure, the hold keeps its attempts so its retry doubles, and
// the hold ends only once a resident has started (pli_d68897e2).
import { readFileSync } from "node:fs";
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { registerRepository } from "@lervo/repository-registry";
import { afterEach, expect, it, vi } from "vitest";

import { checkoutFixture } from "../../../packages/repository-knowledge-runtime/test/fixture.js";
import {
  HOST_RESIDENT_ACTIVATION_RETRY_CEILING_MILLISECONDS,
  HOST_RESIDENT_ACTIVATION_RETRY_MILLISECONDS,
} from "../src/knowledge-host-activation-retry.js";

const ports = vi.hoisted(() => ({
  materialize: vi.fn(async () => "current"),
  open: vi.fn(),
  start: vi.fn(),
  schema: { version: 0 },
}));
vi.mock("../src/terminal-runtime.js", () => ({ ensureHostTerminalRuntime: ports.materialize }));
vi.mock("@lervo/project-storage", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  openProjectStorage: ports.open,
}));
vi.mock("@lervo/project", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  inspectEventWriterCoordinate: async () => ({
    coordinate: { selectedEventSchemaVersion: ports.schema.version },
  }),
}));
vi.mock("@lervo/repository-knowledge-runtime", async (original) => {
  const actual = await original<Record<string, unknown>>();
  const { knowledgeConvergenceEventSchemaVersion } = await import("@lervo/event-contract");
  ports.schema.version = knowledgeConvergenceEventSchemaVersion;
  return { ...actual, startAutonomousKnowledgeWorker: ports.start };
});

const { startHostKnowledgeResidents } = await import("../src/knowledge-host-residents.js");

const fixtures: Awaited<ReturnType<typeof checkoutFixture>>[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const f of fixtures.splice(0))
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function until(condition: () => boolean) {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for the host resident.");
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
  }
}

function hostRepositories(state: string): Array<Record<string, unknown>> {
  try {
    const status = JSON.parse(
      readFileSync(resolve(state, "knowledge-host-resident.json"), "utf8"),
    ) as { repositories: Array<Record<string, unknown>> };
    return status.repositories;
  } catch {
    return [];
  }
}

it("closes the storage a failed start opened, backs its retry off, and ends the hold only once a resident starts", async () => {
  const checkout = await checkoutFixture(true);
  fixtures.push(checkout);
  const state = resolve(checkout.directory, "user-state");
  await mkdir(state, { recursive: true, mode: 0o700 });
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
  const registryPath = resolve(state, "repositories.json");
  await registerRepository({ registryPath, repositoryRoot: checkout.root });
  const root = await realpath(checkout.root);
  await checkout.storage.close();

  let opened = 0;
  let closed = 0;
  ports.open.mockImplementation(async (repositoryRoot: string) => {
    opened += 1;
    return {
      writableEventSchemaVersion: ports.schema.version,
      paths: { repositoryRoot },
      close: async () => {
        closed += 1;
      },
    };
  });
  ports.start.mockImplementation(() => {
    throw Object.assign(new Error("start failed"), { code: "RESIDENT_START_FIXTURE" });
  });
  // A fixed clock makes each armed retry exactly its backoff.
  const clock = new Date("2026-12-20T00:00:00.000Z");
  const armed: number[] = [];
  const realSetTimeout = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((...args: unknown[]) => {
    const delay = args[1];
    if (typeof delay === "number" && delay >= HOST_RESIDENT_ACTIVATION_RETRY_MILLISECONDS)
      armed.push(delay);
    return Reflect.apply(realSetTimeout, globalThis, args) as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout);
  const failures: unknown[] = [];
  const stop = startHostKnowledgeResidents({
    provider: null,
    activate: vi.fn(),
    now: () => clock,
    onFailure: (_root, error) => failures.push(error),
  });
  // Rewriting the watched registry starts a rescan before the retry time.
  const rescan = async () => {
    const before = armed.length;
    await writeFile(`${registryPath}.next`, await readFile(registryPath), { mode: 0o600 });
    await rename(`${registryPath}.next`, registryPath);
    await until(() => armed.length > before);
  };
  try {
    // A checkout file watched for the first time after the first scan can start a second scan
    // within milliseconds, so the wait is for the first retry, not for exactly one.
    await until(() => armed.length >= 1);
    expect(hostRepositories(state)).toEqual([
      {
        repositoryRoot: root,
        state: "held",
        reason: "resident_start_failed",
        detail: "resident_start_fixture",
      },
    ]);
    await rescan();
    await rescan();
    // A watched file may start one more rescan; every failed start counts, whatever their number.
    await until(() => armed.length === ports.start.mock.calls.length);
    const failed = ports.start.mock.calls.length;
    expect(failed).toBeGreaterThanOrEqual(3);
    expect(armed).toEqual(
      Array.from({ length: failed }, (_, attempt) =>
        Math.min(
          HOST_RESIDENT_ACTIVATION_RETRY_MILLISECONDS * 2 ** attempt,
          HOST_RESIDENT_ACTIVATION_RETRY_CEILING_MILLISECONDS,
        ),
      ),
    );
    expect(opened).toBe(failed);
    expect(closed).toBe(failed);
    expect(failures).toHaveLength(failed);
    for (const failure of failures)
      expect(failure).toMatchObject({ code: "RESIDENT_START_FIXTURE" });

    // Once the resident starts, it keeps the storage and the hold ends.
    ports.start.mockImplementation(() => async () => undefined);
    await writeFile(`${registryPath}.next`, await readFile(registryPath), { mode: 0o600 });
    await rename(`${registryPath}.next`, registryPath);
    await until(() => hostRepositories(state).some((entry) => entry.state === "serving"));
    expect(hostRepositories(state)).toEqual([
      { repositoryRoot: root, state: "serving", reason: null, detail: null },
    ]);
    expect(closed).toBe(opened - 1);
  } finally {
    await stop();
  }
  expect(closed).toBe(opened);
});
