import { existsSync } from "node:fs";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { listWorkspaces } from "@lervo/agent-workforce";
import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";
import { readUnreadIntegrationAttempts } from "../src/unread-integration-attempts.js";
import {
  compactConvergenceWorkspaces,
  hasConvergenceWorkspaceRetention,
} from "../src/workspace-retention.js";
import { canonicalIntegrationFixture } from "./canonical-integration-fixture.js";
import { canonicalProviderCalls } from "./canonical-integration-provider.js";

// `reviewKnowledgeJson` is replaced; see `canonicalIntegrationFixture().converge`.
vi.mock("../src/provider-call.js", async () => ({
  reviewKnowledgeJson: (await import("./canonical-integration-provider.js")).canonicalFixtureReview,
}));

const harnesses: Awaited<ReturnType<typeof canonicalIntegrationFixture>>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  canonicalProviderCalls.length = 0;
  for (const { f } of harnesses.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** An open obligation whose one integration is recorded, so both of its checkouts may go. */
async function integrated() {
  const harness = await canonicalIntegrationFixture();
  harnesses.push(harness);
  await harness.cycle(3);
  const { f } = harness;
  const directory = (await resolveRepositoryCoordinationHome(f.root)).integrationAttempts;
  const names = (await readdir(directory)).filter((name) => /^itl_.*\.json$/u.test(name));
  expect(names).toHaveLength(1);
  const attempt = resolve(directory, names[0]!);
  const states = async () => (await listWorkspaces(f.root)).map((item) => item.state);
  expect(await states()).toEqual(["integrated", "integrated"]);
  return { ...harness, directory, attempt, recordId: names[0]!.slice(0, -5), states };
}

it.each([
  ["cut short", (bytes: string) => bytes.slice(0, 80)],
  [
    "of a state this release does not know",
    (bytes: string) => bytes.replace('"integrated"', '"integrated_v2"'),
  ],
])(
  "keeps and reports only the checkouts of an attempt record %s, and the cycle goes on",
  { timeout: 60_000 },
  async (_name, broken) => {
    const { f, attempt, recordId, states, runTurnWithoutDelegation } = await integrated();
    const bytes = await readFile(attempt, "utf8");
    await writeFile(attempt, broken(bytes));

    // A host that does not own convergence asks first; the report alone is a reason to run, once.
    expect(await hasConvergenceWorkspaceRetention(f.storage)).toBe(true);
    expect(await compactConvergenceWorkspaces(f.storage)).toBe(0);
    expect(await states()).toEqual(["integrated", "integrated"]);
    expect(await readUnreadIntegrationAttempts(f.root)).toEqual({
      schemaVersion: 1,
      recordIds: [recordId],
      total: 1,
      keptCheckouts: 2,
    });
    expect(await hasConvergenceWorkspaceRetention(f.storage)).toBe(false);

    // The same checkouts may go as soon as the record reads.
    await writeFile(attempt, bytes);
    expect(await hasConvergenceWorkspaceRetention(f.storage)).toBe(true);
    await writeFile(attempt, broken(bytes));

    // The rest of the turn runs and settles the obligation, which needs no attempt to be read.
    expect(await runTurnWithoutDelegation()).toMatchObject({ status: "processed" });
    expect(await states()).toEqual(["integrated", "integrated"]);
    expect(await compactConvergenceWorkspaces(f.storage)).toBe(2);
    expect(await states()).toEqual(["removed", "removed"]);
    expect(await readUnreadIntegrationAttempts(f.root)).toBeNull();
  },
);

it(
  "retires the checkouts of a readable attempt beside one that does not read",
  { timeout: 60_000 },
  async () => {
    const { f, directory, states } = await integrated();
    const checkouts = (await listWorkspaces(f.root)).map((item) => item.ownerWorkspacePath!);
    await writeFile(resolve(directory, `itl_${"0".repeat(24)}.json`), "{", { mode: 0o600 });
    expect(await compactConvergenceWorkspaces(f.storage)).toBe(2);
    expect(await states()).toEqual(["removed", "removed"]);
    expect(checkouts.some((path) => existsSync(path))).toBe(false);
    expect(await readUnreadIntegrationAttempts(f.root)).toBeNull();
  },
);

it(
  "keeps the checkouts while the stage record that names the integrator is not a settled one",
  { timeout: 60_000 },
  async () => {
    const { f, states } = await integrated();
    const list = f.events.list.bind(f.events);
    const unsettled = vi
      .spyOn(f.events, "list")
      .mockImplementation((query) =>
        list(query).map((event) =>
          event.type === "repository.knowledge.stage.recorded"
            ? { ...event, payload: { ...event.payload, state: "recovery_required" } }
            : event,
        ),
      );
    expect(await compactConvergenceWorkspaces(f.storage)).toBe(0);
    unsettled.mockRestore();
    expect(await states()).toEqual(["integrated", "integrated"]);
    expect(await compactConvergenceWorkspaces(f.storage)).toBe(2);
  },
);

it(
  "keeps the checkouts of an attempt that did not reach integrated, though its stage is recorded",
  { timeout: 60_000 },
  async () => {
    const { f, attempt, states } = await integrated();
    const bytes = await readFile(attempt, "utf8");
    // An advancing attempt holds the same fields, so the record reads.
    await writeFile(attempt, bytes.replace('"integrated"', '"advancing"'));
    expect(await compactConvergenceWorkspaces(f.storage)).toBe(0);
    expect(await states()).toEqual(["integrated", "integrated"]);
    expect(await readUnreadIntegrationAttempts(f.root)).toBeNull();
    await writeFile(attempt, bytes);
    expect(await compactConvergenceWorkspaces(f.storage)).toBe(2);
  },
);
