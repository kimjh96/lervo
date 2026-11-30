import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { readKnowledgePublicationState } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runFollowCycle } from "../src/host-follow-cycle.js";
import { wakeReleaseHeldRepositories } from "../src/host-follow-release-wake.js";
import { cleanDirectories, followHarness, release } from "./host-follow-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  await cleanDirectories();
});

const REQUEST = ".lervo/state/knowledge-resident-request.json";

/** A checkout whose publication waits at the merge gate for `reason`, or has no publication. */
async function repository(reason: string | null): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-release-wake-"));
  roots.push(root);
  if (reason === null) return root;
  await mkdir(resolve(root, ".lervo/state/knowledge"), { recursive: true });
  await writeFile(
    resolve(root, ".lervo/state/knowledge/knowledge-publication.json"),
    JSON.stringify({
      schemaVersion: 1,
      status: "awaiting_checks",
      pullRequestNumber: 7,
      pullRequestUrl: "https://github.invalid/pull/7",
      publishedHead: "a".repeat(40),
      commitCount: 1,
      updatedAt: "2026-11-30T00:00:00.000Z",
      failure: null,
      wait: {
        pullRequestNumber: 7,
        carried: `sha256:${"b".repeat(64)}`,
        head: "a".repeat(40),
        kind: "gate",
        reason,
        attempts: 7,
        since: "2026-11-30T00:00:00.000Z",
      },
    }),
  );
  expect(await readKnowledgePublicationState(root)).toMatchObject({ wait: { reason } });
  return root;
}

const requested = (root: string) =>
  stat(resolve(root, REQUEST)).then(
    () => true,
    () => false,
  );

describe("waking release-held knowledge publications (ADR-0686)", () => {
  it("wakes a repository held on release_in_flight and leaves the others alone", async () => {
    const held = await repository("release_in_flight");
    const draft = await repository("draft");
    const unreadable = await repository("release_unreadable");
    const none = await repository(null);
    expect(await wakeReleaseHeldRepositories([held, draft, unreadable, none])).toEqual([held]);
    expect(JSON.parse(await readFile(resolve(held, REQUEST), "utf8"))).toMatchObject({
      schemaVersion: 1,
    });
    for (const root of [draft, unreadable, none]) expect(await requested(root)).toBe(false);
  });

  it("wakes only when the follower sees a newer published release", async () => {
    const harness = await followHarness();
    const wake = vi.fn(async () => []);
    const dependencies = { ...harness.dependencies, wakeReleaseHeld: wake };
    await runFollowCycle(dependencies);
    await runFollowCycle(dependencies);
    // The first listing sees v9.9.9; a later listing of the same release wakes nothing.
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenLastCalledWith(["/repositories/one", "/repositories/two"]);
    await runFollowCycle(dependencies);
    expect(wake).toHaveBeenCalledTimes(1);
    harness.releases.push(release("9.9.10"));
    await runFollowCycle(dependencies);
    expect(wake).toHaveBeenCalledTimes(2);
  });

  it("never fails the cycle when waking fails", async () => {
    const harness = await followHarness();
    const dependencies = {
      ...harness.dependencies,
      wakeReleaseHeld: async () => {
        throw new Error("unreadable registry");
      },
    };
    await runFollowCycle(dependencies);
    await expect(runFollowCycle(dependencies)).resolves.toMatchObject({
      outcome: "current",
      tag: "v9.9.9",
    });
  });
});
