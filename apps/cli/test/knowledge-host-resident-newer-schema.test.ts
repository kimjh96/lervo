// The host resident opens a checkout whose history a newer Lervo moved on through the real project
// storage, as after an upgrade while this release still runs (pli_5ab7aaeb).
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { readableEventSchemaVersions } from "@lervo/event-contract";
import { registerRepository } from "@lervo/repository-registry";
import { afterEach, expect, it, vi } from "vitest";

import { fixture } from "../../../packages/repository-knowledge-runtime/test/fixture.js";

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

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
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

/** The reason the checkout's resident heartbeat reports, or null without one. */
function healthReason(root: string): string | null {
  const path = resolve(root, ".lervo/state/knowledge/resident-health.sqlite");
  if (!existsSync(path)) return null;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare("SELECT reason FROM residents WHERE state = 'attention'").get() as
      { reason: string | null } | undefined;
    return row?.reason ?? null;
  } finally {
    db.close();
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

function scanCompletedAt(state: string): string | null {
  try {
    return (
      JSON.parse(readFileSync(resolve(state, "knowledge-host-resident.json"), "utf8")) as {
        scan: { completedAt: string | null };
      }
    ).scan.completedAt;
  } catch {
    return null;
  }
}

/** Replaces a watched file by rename, as Lervo writes it, so a rescan never reads it half written. */
async function replace(path: string, content: string | Buffer) {
  await writeFile(`${path}.next`, content, { mode: 0o600 });
  await rename(`${path}.next`, path);
}

it("holds a checkout a newer Lervo moved on, without activating or failing, until its coordinate changes", async () => {
  const checkout = await fixture(true);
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
  await replace(
    coordinatePath,
    JSON.stringify({
      schemaVersion: 27,
      projectId: "prj_convergence_runtime",
      // One past what this release reads, so a release that reads a new schema keeps this newer.
      selectedEventSchemaVersion: Math.max(...readableEventSchemaVersions) + 1,
      activationEvidence: {
        activationId: "evact_newer",
        observedAt: "2026-12-20T00:00:00.000Z",
        configurationHash: `sha256:${"0".repeat(64)}`,
        readers: [],
      },
    }),
  );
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
      reason: "event_schema_newer",
      detail: "event_writer_schema_newer",
    };
    await until(() => hostRepositories(state).some((entry) => entry.state === "held"));
    expect(hostRepositories(state)).toEqual([held]);
    await until(() => healthReason(root) !== null);
    expect(healthReason(root)).toBe("event_schema_newer");

    // A rescan another input starts opens it again, holds it again, and reports no failure.
    const scanned = scanCompletedAt(state);
    await replace(registryPath, readFileSync(registryPath));
    await until(() => scanCompletedAt(state) !== scanned);
    expect(hostRepositories(state)).toEqual([held]);
    expect(activate).not.toHaveBeenCalled();
    expect(ports.start).not.toHaveBeenCalled();
    expect(failures.filter((failure) => failure.root === root)).toEqual([]);

    // The watched coordinate is the signal. The fixture's own writer is older than the resident,
    // so once this release reads it again, it tries activation and holds for that reason instead.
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
    await until(() => healthReason(root) === "event_schema_outdated");
    expect(failures.filter((failure) => failure.root === root)).toEqual([]);
  } finally {
    await stop();
  }
});
