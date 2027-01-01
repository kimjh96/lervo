import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const observe = vi.hoisted(() => vi.fn());
vi.mock("@lervo/repository-knowledge", async (original) => ({
  ...(await original<typeof import("@lervo/repository-knowledge")>()),
  observeDocumentFreshnessFindings: observe,
}));

const { defaultRepositoryKnowledgePolicy } = await import("@lervo/repository-knowledge");
const { runDocumentFreshnessCycle } = await import("../src/freshness-stage.js");
const { knowledgeStoreViewLocation } = await import("../src/knowledge-store-view-location.js");

const directories: string[] = [];
afterEach(async () => {
  observe.mockReset();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function checkoutWithView(baseCommit: string) {
  const checkoutRoot = await realpath(await mkdtemp(join(tmpdir(), "lervo-view-base-")));
  directories.push(checkoutRoot);
  const location = knowledgeStoreViewLocation(checkoutRoot);
  await mkdir(location.viewRoot, { recursive: true });
  await mkdir(dirname(location.registrationPath), { recursive: true });
  await writeFile(
    location.registrationPath,
    JSON.stringify({ schemaVersion: 1, ...location, baseCommit, baseDigest: null }),
  );
  const policy = JSON.stringify(defaultRepositoryKnowledgePolicy);
  for (const root of [checkoutRoot, location.viewRoot]) {
    await mkdir(join(root, ".lervo/knowledge"), { recursive: true });
    await writeFile(join(root, ".lervo/knowledge/policy.yaml"), policy);
  }
  return location;
}

const cycle = (repositoryRoot: string) =>
  runDocumentFreshnessCycle({
    context: {
      storage: { paths: { repositoryRoot }, writableEventSchemaVersion: Number.MAX_SAFE_INTEGER },
      now: () => new Date("2026-12-22T09:00:00.000Z"),
    } as never,
  });

it("names the view's assembled commit and its checkout to the observation, and none in a checkout (ADR-0887, ADR-1064)", async () => {
  observe.mockResolvedValue({ status: "unavailable" });
  const { checkoutRoot, viewRoot } = await checkoutWithView("a".repeat(40));
  await cycle(viewRoot);
  expect(observe).toHaveBeenLastCalledWith(
    expect.objectContaining({
      repositoryRoot: viewRoot,
      assembledCommit: "a".repeat(40),
      agentCheckout: checkoutRoot,
    }),
  );
  await cycle(checkoutRoot);
  expect(observe).toHaveBeenLastCalledWith(
    expect.objectContaining({
      repositoryRoot: checkoutRoot,
      assembledCommit: null,
      agentCheckout: null,
    }),
  );
});

it("gives the observation its own clock, to end between questions by (ADR-1206)", async () => {
  observe.mockResolvedValue({ status: "unavailable" });
  const { checkoutRoot } = await checkoutWithView("a".repeat(40));
  await cycle(checkoutRoot);
  const { clock } = observe.mock.lastCall![0] as { clock(): Date };
  expect(clock()).toEqual(new Date("2026-12-22T09:00:00.000Z"));
});
