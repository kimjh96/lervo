// The host resident opens a checkout whose writer coordinate is damaged through the real project
// storage: it holds the checkout under the failure's code instead of listing it as served
// (pli_a54803de).
import { readFileSync } from "node:fs";
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { registerRepository } from "@lervo/repository-registry";
import { afterEach, expect, it, vi } from "vitest";

import { checkoutFixture } from "../../../packages/repository-knowledge-runtime/test/fixture.js";

const ports = vi.hoisted(() => ({
  materialize: vi.fn(async () => "current"),
  start: vi.fn(() => async () => undefined),
}));
vi.mock("../src/terminal-runtime.js", () => ({ ensureHostTerminalRuntime: ports.materialize }));
vi.mock("@lervo/repository-knowledge-runtime", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  startAutonomousKnowledgeWorker: ports.start,
}));

const { startHostKnowledgeResidents } = await import("../src/knowledge-host-residents.js");
const { residentStartFailureCode } = await import("../src/knowledge-host-resident-admission.js");
const { inspectKnowledgeResidentHealth } = await import("@lervo/repository-knowledge-runtime");

const fixtures: Awaited<ReturnType<typeof checkoutFixture>>[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  for (const f of fixtures.splice(0))
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function until(condition: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 10_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for the host resident.");
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
  }
}

/**
 * The reason the checkout's resident reports while it needs attention, or null otherwise, read as
 * the product reads it: a store its writer has not yet given its tables is no resident (pli_acc9d959).
 */
async function healthReason(root: string): Promise<string | null> {
  const health = await inspectKnowledgeResidentHealth(root);
  return health.state === "attention" ? health.reason : null;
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

/** Replaces a watched file by rename, as Lervo writes it, so a rescan never reads it half written. */
async function replace(path: string, content: string | Buffer) {
  await writeFile(`${path}.next`, content, { mode: 0o600 });
  await rename(`${path}.next`, path);
}

it("holds a checkout it cannot open under the failure's code, never as served, until its coordinate changes", async () => {
  const checkout = await checkoutFixture(true);
  fixtures.push(checkout);
  const state = resolve(checkout.directory, "user-state");
  await mkdir(state, { recursive: true, mode: 0o700 });
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
  const registryPath = resolve(state, "repositories.json");
  await registerRepository({ registryPath, repositoryRoot: checkout.root });
  const root = await realpath(checkout.root);
  await checkout.storage.close();
  const coordinatePath = resolve(root, ".lervo/data/event-contract.json");
  const current = await readFile(coordinatePath).catch(() => null);
  await replace(coordinatePath, "{");
  const failures: Array<{ root: string; error: unknown }> = [];
  const activate = vi.fn(async () => ({
    status: "held" as const,
    code: "terminal_hook_reader_stale" as const,
  }));
  const stop = startHostKnowledgeResidents({
    provider: null,
    activate,
    onFailure: (failedRoot, error) => failures.push({ root: failedRoot, error }),
  });
  try {
    const held = {
      repositoryRoot: root,
      state: "held",
      reason: "resident_start_failed",
      detail: "event_writer_coordinate_invalid",
    };
    await until(() => hostRepositories(state).some((entry) => entry.state === "held"));
    expect(hostRepositories(state)).toEqual([held]);
    await until(async () => (await healthReason(root)) !== null);
    expect(await healthReason(root)).toBe("resident_start_failed");
    // The whole error still reaches the failure log for each open; a rescan the newly watched
    // coordinate starts may open it once more.
    const opened = failures.filter((failure) => failure.root === root);
    expect(opened.length).toBeGreaterThan(0);
    for (const failure of opened)
      expect(failure.error).toMatchObject({ code: "event_writer_coordinate_invalid" });
    expect(activate).not.toHaveBeenCalled();
    expect(ports.start).not.toHaveBeenCalled();

    // The watched coordinate is the signal. The fixture's own writer is older than the resident,
    // so once this release can open it, it tries activation and holds for that reason instead.
    if (current === null) await rm(coordinatePath);
    else await replace(coordinatePath, current);
    await until(() => hostRepositories(state).some((entry) => entry.reason !== held.reason));
    expect(hostRepositories(state)).toEqual([
      {
        repositoryRoot: root,
        state: "held",
        reason: "event_schema_outdated",
        detail: "terminal_hook_reader_stale",
      },
    ]);
    expect(activate).toHaveBeenCalledWith(root);
    await until(async () => (await healthReason(root)) === "event_schema_outdated");
  } finally {
    await stop();
  }
});

it("names the closed code a failed start carries, lower-cased, and unknown without one", () => {
  expect(residentStartFailureCode(Object.assign(new Error("x"), { code: "EACCES" }))).toBe(
    "eacces",
  );
  expect(residentStartFailureCode({ code: "event_writer_coordinate_invalid" })).toBe(
    "event_writer_coordinate_invalid",
  );
  expect(residentStartFailureCode(new Error("no code"))).toBeNull();
  expect(residentStartFailureCode({ code: "not a code" })).toBeNull();
  expect(residentStartFailureCode(null)).toBeNull();
});
