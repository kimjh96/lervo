import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ForgeObservation } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { readForgeObservations, recordForgeObservations } from "../src/forge-observations-file.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function file(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-forge-observations-"));
  roots.push(root);
  return join(root, "forge-observations.json");
}

const juno = `agt_${"a".repeat(24)}`;
const now = new Date("2026-12-01T10:10:00.000Z");
const review = (agentId: string | null, occurredAt: string): ForgeObservation => ({
  anchor: { kind: "pull_request", repository: "kimjh96/lervo", number: 908 },
  event: "review_commented",
  agentId,
  source: "hook",
  occurredAt,
});

describe("the forge observation file", () => {
  it("reads a missing file as no observations", async () => {
    expect(await readForgeObservations(await file())).toEqual([]);
  });

  it("keeps what every session's hook adds, oldest first, without command or body text", async () => {
    const path = await file();
    await Promise.all([
      recordForgeObservations(path, [review(juno, "2026-12-01T10:00:02.000Z")], now),
      recordForgeObservations(path, [review(null, "2026-12-01T10:00:01.000Z")], now),
    ]);
    expect(await readForgeObservations(path)).toEqual([
      review(null, "2026-12-01T10:00:01.000Z"),
      review(juno, "2026-12-01T10:00:02.000Z"),
    ]);
    expect(Object.keys(JSON.parse(await readFile(path, "utf8")))).toEqual([
      "schemaVersion",
      "observations",
    ]);
  });

  it("reads a corrupt file, or one with a record that is not one, as unreadable", async () => {
    const path = await file();
    await writeFile(path, "{ not json", { mode: 0o600 });
    expect(await readForgeObservations(path)).toBeNull();
    await writeFile(
      path,
      JSON.stringify({ schemaVersion: 1, observations: [{ event: "pr_merged" }] }),
      { mode: 0o600 },
    );
    expect(await readForgeObservations(path)).toBeNull();
    // The next record replaces the unreadable cache.
    await recordForgeObservations(path, [review(juno, "2026-12-01T10:00:03.000Z")], now);
    expect(await readForgeObservations(path)).toEqual([review(juno, "2026-12-01T10:00:03.000Z")]);
  });
});
