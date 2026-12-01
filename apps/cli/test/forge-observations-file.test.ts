import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { reviewCommentsOn, type ForgeObservation } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  keepForgeHookRecordsAfter,
  readForgeObservations,
  recordForgeObservations,
} from "../src/forge-observations-file.js";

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
const orin = `agt_${"b".repeat(24)}`;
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
    expect(await readForgeObservations(await file())).toEqual({
      observations: [],
      hookEvictedThrough: null,
      keepHooksAfter: null,
    });
  });

  it("keeps what every session's hook adds, oldest first, without command or body text", async () => {
    const path = await file();
    await Promise.all([
      recordForgeObservations(path, [review(juno, "2026-12-01T10:00:02.000Z")], now),
      recordForgeObservations(path, [review(null, "2026-12-01T10:00:01.000Z")], now),
    ]);
    expect((await readForgeObservations(path))?.observations).toEqual([
      review(null, "2026-12-01T10:00:01.000Z"),
      review(juno, "2026-12-01T10:00:02.000Z"),
    ]);
    expect(Object.keys(JSON.parse(await readFile(path, "utf8")))).toEqual([
      "schemaVersion",
      "observations",
      "hookEvictedThrough",
      "keepHooksAfter",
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
    // The next record replaces the unreadable cache, and every record it lost is behind the
    // watermark, so a comment of the shared account from before now is never anyone's.
    await recordForgeObservations(path, [review(juno, "2026-12-01T10:00:03.000Z")], now);
    expect(await readForgeObservations(path)).toEqual({
      observations: [review(juno, "2026-12-01T10:00:03.000Z")],
      hookEvictedThrough: now.toISOString(),
      keepHooksAfter: null,
    });
  });

  it("never lets a recreated file's lost hook record end its holder's own wait", async () => {
    const path = await file();
    await writeFile(path, "{ not json", { mode: 0o600 });
    // The file is recreated; Juno's hook record of its own review at 10:00 was in what was lost.
    await recordForgeObservations(path, [review(orin, "2026-12-01T10:05:00.000Z")], now);
    // The next poll reads Juno's review again, as the shared account's, with no hook record.
    await recordForgeObservations(
      path,
      [
        {
          ...review(null, "2026-12-01T10:00:00.000Z"),
          source: "poll",
          forgeId: "PRR_juno",
          ownAccount: true,
        },
      ],
      now,
    );
    const log = await readForgeObservations(path);
    if (log === null) throw new Error("unreadable");
    const later = new Date("2026-12-01T11:00:00.000Z");
    expect(reviewCommentsOn(log, { repository: "kimjh96/lervo", number: 908 }, later)).toEqual([
      { at: "2026-12-01T10:00:00.000Z", authorAgentId: null, unattributed: true },
      { at: "2026-12-01T10:05:00.000Z", authorAgentId: orin },
    ]);
  });

  it("keeps hook records after the oldest open review wait past 7 days", async () => {
    const path = await file();
    await keepForgeHookRecordsAfter(path, "2026-11-20T00:00:00.000Z", now);
    await recordForgeObservations(path, [review(juno, "2026-11-21T00:00:00.000Z")], now);
    expect((await readForgeObservations(path))?.observations).toHaveLength(1);
    // Once no review wait is open, the old record goes and the watermark marks it.
    await keepForgeHookRecordsAfter(path, null, now);
    expect(await readForgeObservations(path)).toEqual({
      observations: [],
      hookEvictedThrough: "2026-11-21T00:00:00.000Z",
      keepHooksAfter: null,
    });
  });
});
