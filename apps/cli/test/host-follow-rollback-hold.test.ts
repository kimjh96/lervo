import { readFile } from "node:fs/promises";

import { afterEach, describe, expect, it } from "vitest";

import { runFollowCycle } from "../src/host-follow-cycle.js";
import type { RepositoryReading } from "../src/host-follow-rollback-hold.js";
import { readActiveCli } from "../src/host-follow-runtime.js";
import { readFollowState } from "../src/host-follow-state.js";
import {
  cleanDirectories,
  followHarness,
  release,
  upgradeResult,
  type FollowHarness,
} from "./host-follow-fixture.js";

afterEach(cleanDirectories);

/** v9.9.10 is out, and its pass meets a host failure in the second repository. */
async function failingRelease(
  answer: (repositoryRoot: string) => RepositoryReading,
): Promise<{ harness: FollowHarness; asked: [string, string][] }> {
  const harness = await followHarness();
  await runFollowCycle(harness.dependencies);
  harness.behavior.current = (args, version) => {
    if (version !== "9.9.10" || args[2] !== "/repositories/two") return upgradeResult("current");
    return args.includes("--apply")
      ? { kind: "failed", code: "node_fleet_readiness_timeout" }
      : upgradeResult("ready", { planId: "plan_node" });
  };
  harness.releases.push(release("9.9.10"));
  const asked: [string, string][] = [];
  harness.dependencies.readRepository = async (executable, repositoryRoot) => {
    asked.push([await readFile(executable, "utf8"), repositoryRoot]);
    return answer(repositoryRoot);
  };
  return { harness, asked };
}

describe("the reader check before an automatic rollback (ADR-0897)", () => {
  it("rolls back when the previous CLI reads every repository or one has no store", async () => {
    const { harness, asked } = await failingRelease((root) =>
      root === "/repositories/one" ? { kind: "readable" } : { kind: "absent" },
    );
    expect(await runFollowCycle(harness.dependencies)).toMatchObject({ outcome: "rolled_back" });
    expect((await readActiveCli(harness.layout)).version).toBe("9.9.9");
    // The install that would come back is the one asked, once per registered repository.
    expect(asked.map(([, root]) => root)).toEqual(["/repositories/one", "/repositories/two"]);
    expect(asked.every(([source]) => source.includes("lervo 9.9.9"))).toBe(true);
    expect((await readFollowState(harness.layout)).failedTags[0]).not.toHaveProperty(
      "rollbackHold",
    );
  });

  // The first or the last repository alone is enough, so every one is asked.
  it.each([
    ["first", "/repositories/one"],
    ["last", "/repositories/two"],
  ])("keeps the failed release when only the %s repository is refused", async (_which, refused) => {
    const { harness } = await failingRelease((root) =>
      root === refused
        ? { kind: "refused", code: "event_writer_schema_newer" }
        : { kind: "readable" },
    );
    expect(await runFollowCycle(harness.dependencies)).toMatchObject({
      outcome: "rollback_held",
      tag: "v9.9.10",
      code: "host_follow_rollback_unreadable",
    });
    expect((await readActiveCli(harness.layout)).version).toBe("9.9.10");
    const state = await readFollowState(harness.layout);
    expect(state.inFlight).toBeNull();
    expect(state.failedTags).toMatchObject([
      {
        tag: "v9.9.10",
        code: "node_fleet_readiness_timeout",
        rollbackHold: {
          code: "host_follow_rollback_unreadable",
          repositories: [{ repositoryRoot: refused, readerCode: "event_writer_schema_newer" }],
        },
      },
    ]);
  });

  it("names every repository the previous CLI refuses", async () => {
    const { harness } = await failingRelease(() => ({
      kind: "refused",
      code: "event_writer_schema_newer",
    }));
    await runFollowCycle(harness.dependencies);
    expect((await readFollowState(harness.layout)).failedTags[0]?.rollbackHold).toEqual({
      code: "host_follow_rollback_unreadable",
      repositories: ["/repositories/one", "/repositories/two"].map((repositoryRoot) => ({
        repositoryRoot,
        readerCode: "event_writer_schema_newer",
      })),
    });
  });

  it("installs the next release after a held rollback", async () => {
    const { harness } = await failingRelease(() => ({
      kind: "refused",
      code: "event_writer_schema_newer",
    }));
    await runFollowCycle(harness.dependencies);
    await harness.runActive();
    harness.behavior.current = () => upgradeResult("current");
    harness.releases.push(release("9.9.11"));
    expect(await runFollowCycle(harness.dependencies)).toMatchObject({ tag: "v9.9.11" });
    expect((await readActiveCli(harness.layout)).version).toBe("9.9.11");
  });

  it("holds under its own code when the previous CLI gives no answer", async () => {
    const { harness } = await failingRelease(() => ({ kind: "unanswered" }));
    expect(await runFollowCycle(harness.dependencies)).toMatchObject({
      outcome: "rollback_held",
      code: "host_follow_rollback_unverified",
    });
    expect((await readActiveCli(harness.layout)).version).toBe("9.9.10");
  });

  it("keeps the intent when a stop request cuts the reading short", async () => {
    const stop = new AbortController();
    const { harness } = await failingRelease(() => {
      stop.abort();
      return { kind: "unanswered" };
    });
    harness.dependencies.signal = stop.signal;
    const answer = harness.dependencies.readRepository;
    const signals: (AbortSignal | undefined)[] = [];
    harness.dependencies.readRepository = async (executable, root, signal) => {
      signals.push(signal);
      return answer(executable, root, signal);
    };
    expect(await runFollowCycle(harness.dependencies)).toMatchObject({ outcome: "interrupted" });
    // The question itself gets the stop request, so a slow CLI does not outlive it.
    expect(new Set(signals)).toEqual(new Set([stop.signal]));
    expect((await readFollowState(harness.layout)).inFlight).toMatchObject({
      tag: "v9.9.10",
      rollback: { code: "node_fleet_readiness_timeout" },
    });
    delete harness.dependencies.signal;
    harness.dependencies.readRepository = async () => ({ kind: "readable" });
    expect(await runFollowCycle(harness.dependencies)).toMatchObject({ outcome: "rolled_back" });
  });
});
