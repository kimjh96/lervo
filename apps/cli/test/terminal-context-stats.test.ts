import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { terminalContextStats } from "../src/terminal-context-stats.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("counts served hooks, starts, exits, and retirements by lane, and removes stale temporaries", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stats-"));
  roots.push(root);
  const stale = resolve(root, "context-stats.json.4242.tmp");
  const recent = resolve(root, "context-stats.json.4243.tmp");
  const staleExit = resolve(root, "context-stats.json.4242.exit.tmp");
  await writeFile(stale, "{}");
  await writeFile(staleExit, "{}");
  await writeFile(recent, "{}");
  const old = new Date(Date.now() - 120_000);
  await utimes(stale, old, old);
  await utimes(staleExit, old, old);
  const stats = terminalContextStats(`sha256:${"a".repeat(64)}`, 3, root);
  stats.outcome("served", { kind: "stop", launcher: "host", lane: 2 });
  stats.outcome("served", { kind: "prompt", launcher: "host", lane: 1 });
  stats.outcome("busy");
  stats.started(1);
  stats.started(2);
  stats.started(2);
  stats.ended(2, "exited");
  stats.ended(2, "retired");
  await stats.flush();
  const written = JSON.parse(await readFile(resolve(root, "context-stats.json"), "utf8"));
  expect(written).toMatchObject({
    lanes: 3,
    served: 2,
    servedKinds: { stop: 1, prompt: 1 },
    servedLanes: { "1": 1, "2": 1 },
    laneStarts: { "1": 1, "2": 2 },
    laneExits: { "2": 1 },
    laneRetirements: { "2": 1 },
    declined: { busy: 1 },
  });
  await vi.waitFor(async () => {
    const left = await readdir(root);
    expect(left).not.toContain("context-stats.json.4242.tmp");
    expect(left).not.toContain("context-stats.json.4242.exit.tmp");
  });
  const names = await readdir(root);
  // A writer may still be between its write and its rename.
  expect(names).toContain("context-stats.json.4243.tmp");
});

it("tallies what held each slot at a busy decline, unknown kept apart, with the latest declines", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stats-"));
  roots.push(root);
  const stats = terminalContextStats(`sha256:${"a".repeat(64)}`, 3, root);
  const server = {
    lane: 1,
    state: "holding",
    holding: { kind: "stop", heldMilliseconds: 900, phase: "records", work: ["claim_record"] },
  } as const;
  const silent = {
    lane: 2,
    state: "holding",
    holding: { kind: "tool", heldMilliseconds: 40, phase: null, work: null },
  } as const;
  const declinedAt = Date.parse("2026-12-19T03:00:00.000Z");
  stats.busyDecline("tool", [server, silent, { lane: 3, state: "loading" }], declinedAt);
  stats.busyDecline(
    "prompt",
    [
      { ...server, holding: { ...server.holding, phase: "hook", work: ["claim_record", "hook"] } },
      { lane: 2, state: "free" },
      { lane: 3, state: "failure_wait" },
    ],
    declinedAt + 1000,
  );
  await stats.flush();
  const written = JSON.parse(await readFile(resolve(root, "context-stats.json"), "utf8"));
  expect(written.busyDeclines).toMatchObject({
    count: 2,
    holders: {
      "1": { "stop:records": 1, "stop:hook": 1 },
      "2": { "tool:unknown": 1, free: 1 },
      "3": { loading: 1, failure_wait: 1 },
    },
    // A lane that did not answer counts as unknown, never as holding no work.
    work: { "1": { claim_record: 2, hook: 1 }, "2": { unknown: 1 } },
  });
  // Each sample is dated at its decline, not when the lanes' answers arrived.
  expect(
    written.busyDeclines.recent.map((each: { kind: string; at: string }) => [each.kind, each.at]),
  ).toEqual([
    ["tool", "2026-12-19T03:00:00.000Z"],
    ["prompt", "2026-12-19T03:00:01.000Z"],
  ]);
  expect(written.busyDeclines.recent[0].slots).toEqual([
    server,
    silent,
    { lane: 3, state: "loading" },
  ]);
  for (let index = 0; index < 100; index += 1)
    stats.busyDecline("stop", [{ lane: 1, state: "free" }], declinedAt);
  await stats.flush();
  const later = JSON.parse(await readFile(resolve(root, "context-stats.json"), "utf8"));
  expect(later.busyDeclines.count).toBe(102);
  // Only the latest hundred are kept as samples; the tallies count every decline.
  expect(later.busyDeclines.recent).toHaveLength(100);
  expect(later.busyDeclines.recent.every((each: { kind: string }) => each.kind === "stop")).toBe(
    true,
  );
  expect(later.busyDeclines.holders["1"]).toEqual({
    "stop:records": 1,
    "stop:hook": 1,
    free: 100,
  });
});
