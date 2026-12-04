import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const knowledge = vi.hoisted(() => ({
  mode: "throw" as "throw" | "hang",
  start: vi.fn(),
}));
vi.mock("../src/deployment-knowledge.js", () => ({
  startDeploymentKnowledgeLoop: knowledge.start,
}));

const { NODE_RUNTIME_HEALTH_FILE, loadNodeRuntimeConfig, openNodeRuntime } =
  await import("../src/index.js");
const { nodeRuntimeFixture, removeTemporaryRoots, temporaryRoot } = await import("./fixture.js");

const stateDirectories: string[] = [];

beforeEach(async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-node-loop-state-"));
  stateDirectories.push(directory);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", directory);
  knowledge.start.mockReset();
  knowledge.start.mockImplementation(async (input: { signal: AbortSignal }) => {
    if (knowledge.mode === "throw") throw new Error("private knowledge start failure");
    // A start that never finishes on its own; only the Node's stop ends it.
    await new Promise<void>((resolvePromise) =>
      input.signal.addEventListener("abort", () => resolvePromise(), { once: true }),
    );
    return async () => undefined;
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    stateDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
  await removeTemporaryRoots();
});

async function health(repositoryRoot: string): Promise<Record<string, unknown>> {
  return JSON.parse(
    await readFile(resolve(repositoryRoot, ".lervo/state", NODE_RUNTIME_HEALTH_FILE), "utf8"),
  ) as Record<string, unknown>;
}

it("reports knowledge_loop_start_failed and closes failed when the knowledge loop cannot start (ADR-0694)", async () => {
  knowledge.mode = "throw";
  const root = await temporaryRoot();
  const fixture = await nodeRuntimeFixture(root);
  const deployment = await openNodeRuntime(await loadNodeRuntimeConfig(fixture.configPath));
  await deployment.start();
  await expect(deployment.closed).resolves.toEqual({
    status: "failed",
    failureCode: "local_loop_failed",
  });
  // The last snapshot is `stopping`; the failure it recorded first stays in `sync`.
  expect(await health(fixture.repositoryRoot)).toMatchObject({
    sync: { status: "unavailable", failureCode: "knowledge_loop_start_failed" },
  });
  expect(JSON.stringify(await health(fixture.repositoryRoot))).not.toContain("private");
});

it("never reports ready while the knowledge loop has not started (ADR-0694)", async () => {
  knowledge.mode = "hang";
  const root = await temporaryRoot();
  const fixture = await nodeRuntimeFixture(root);
  const deployment = await openNodeRuntime(await loadNodeRuntimeConfig(fixture.configPath));
  await deployment.start();
  await vi.waitFor(() => expect(knowledge.start).toHaveBeenCalledTimes(1));
  for (let observation = 0; observation < 10; observation += 1) {
    expect(await health(fixture.repositoryRoot)).toMatchObject({
      status: "starting",
      sync: { status: "pending" },
    });
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 30));
  }
  await expect(deployment.close()).resolves.toEqual({ status: "stopped" });
});
