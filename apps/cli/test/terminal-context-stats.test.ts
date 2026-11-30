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
  await writeFile(stale, "{}");
  await writeFile(recent, "{}");
  const old = new Date(Date.now() - 120_000);
  await utimes(stale, old, old);
  const stats = terminalContextStats(`sha256:${"a".repeat(64)}`, 3, root);
  stats.outcome("served", { kind: "stop", launcher: "host", lane: 2 });
  stats.outcome("served", { kind: "prompt", launcher: "host", lane: 1 });
  stats.outcome("busy");
  stats.started(1);
  stats.started(2);
  stats.started(2);
  stats.ended(2, "exited");
  stats.ended(2, "retired");
  await vi.waitFor(async () => {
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
  });
  const names = await readdir(root);
  expect(names).not.toContain("context-stats.json.4242.tmp");
  // A writer may still be between its write and its rename.
  expect(names).toContain("context-stats.json.4243.tmp");
});
