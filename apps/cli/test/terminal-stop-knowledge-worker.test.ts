import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { recordKnowledgeResidentHealth } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { residentServes, startStopKnowledgeWorker } from "../src/terminal-stop-knowledge-worker.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A launch that records what it would start instead of starting a gigabyte process. */
function launches() {
  const started: string[][] = [];
  return {
    started,
    launch: async (input: { args: readonly string[] }) => (started.push([...input.args]), true),
  };
}

describe("the one-shot knowledge worker a Stop starts (pli_951c0015)", () => {
  it("starts nothing while a host resident serves the checkout", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-stop-worker-"));
    roots.push(root);
    // A resident in this process, as the host's resident service records itself.
    await recordKnowledgeResidentHealth({ repositoryRoot: root, workerId: "host", state: "idle" });
    const { started, launch } = launches();
    try {
      expect(
        await startStopKnowledgeWorker(
          { root, provider: "claude" },
          { workerEntry: async () => "/lervo/cli.js", launch },
        ),
      ).toBe("resident_serves");
      expect(started).toEqual([]);
    } finally {
      await recordKnowledgeResidentHealth({
        repositoryRoot: root,
        workerId: "host",
        state: "stopped",
      });
    }
    // Once the resident stops, the Stop starts the worker again.
    expect(
      await startStopKnowledgeWorker(
        { root, provider: "claude" },
        { workerEntry: async () => "/lervo/cli.js", launch },
      ),
    ).toBe("started");
    expect(started).toEqual([["knowledge", "worker", "--once", "--provider", "claude"]]);
  });

  it("starts nothing without a bound CLI, and reports a launch that failed", async () => {
    const { launch } = launches();
    const absent = { residentServes: async () => false };
    expect(
      await startStopKnowledgeWorker(
        { root: "/repo", provider: "codex" },
        { ...absent, workerEntry: async () => null, launch },
      ),
    ).toBe("no_binding");
    expect(
      await startStopKnowledgeWorker(
        { root: "/repo", provider: "codex" },
        {
          ...absent,
          workerEntry: async () => "/lervo/cli.js",
          launch: async () => {
            throw new Error("spawn failed");
          },
        },
      ),
    ).toBe("failed");
  });

  it("counts a resident too old to write the events as not serving", () => {
    const live = { heartbeatAt: "2026-12-04T00:00:00.000Z" };
    expect(residentServes({ ...live, status: "healthy", state: "idle", reason: null })).toBe(true);
    expect(
      residentServes({ ...live, status: "degraded", state: "attention", reason: "other" }),
    ).toBe(true);
    expect(
      residentServes({
        ...live,
        status: "degraded",
        state: "attention",
        reason: "event_schema_outdated",
      }),
    ).toBe(false);
    expect(
      residentServes({
        ...live,
        status: "degraded",
        state: "attention",
        reason: "event_schema_newer",
      }),
    ).toBe(false);
    expect(
      residentServes({
        ...live,
        status: "degraded",
        state: "attention",
        reason: "resident_start_failed",
      }),
    ).toBe(false);
    expect(
      residentServes({ status: "not_running", state: null, heartbeatAt: null, reason: null }),
    ).toBe(false);
  });
});
