import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, it } from "vitest";

import { inspectOperatingAttention } from "../src/operating-attention-inspection.js";
import { readStoppedPreparationAttention } from "../src/stopped-preparation-attention.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

const FOLDER = ".lervo/state/knowledge/stopped-preparation";
const AT = "2026-12-29T00:00:00.000Z";

/** The record a stopped preparation leaves of one cache it could not store. */
async function left(root: string, cache: string, text: string): Promise<void> {
  await mkdir(join(root, FOLDER), { recursive: true });
  await writeFile(join(root, FOLDER, `${cache}.json`), text);
}

const record = (cache: string, why: Record<string, unknown>) =>
  JSON.stringify({ schemaVersion: 1, at: AT, unstored: { cache, ...why } });

it("names each cache that stopped preparations left unstored, with why and what to do", async () => {
  const { root } = await repository();
  expect(await readStoppedPreparationAttention(root)).toEqual([]);

  await left(
    root,
    "corpus",
    record("corpus", { code: "preparation_cache_oversize", bytes: 200, maximumBytes: 100 }),
  );
  await left(
    root,
    "file-reads",
    record("file-reads", { code: "preparation_cache_write_failed", reason: "ENOSPC" }),
  );
  await left(
    root,
    "source-units",
    record("source-units", { code: "preparation_cache_directory_unsafe" }),
  );
  await left(root, "ranker", "{");
  expect(await readStoppedPreparationAttention(root)).toEqual([
    {
      code: "stopped_preparation_cache_oversize",
      command: expect.stringMatching(/^report it to the Lervo maintainers/u) as string,
      detail: `corpus · it is 200 bytes, over the 100-byte bound · stopped at ${AT}`,
    },
    {
      code: "stopped_preparation_cache_write_failed",
      command: expect.stringMatching(/^let Lervo write .*ENOSPC/u) as string,
      detail: `file-reads · the write failed with ENOSPC · stopped at ${AT}`,
    },
    {
      code: "stopped_preparation_cache_directory_unsafe",
      command: expect.stringMatching(/^make .* a folder that is not a link/u) as string,
      detail: `source-units · its directory under .lervo/state is missing, not a directory, or a link · stopped at ${AT}`,
    },
    {
      code: "stopped_preparation_unread",
      command: expect.stringMatching(/is unknown$/u) as string,
      detail: `${FOLDER}/ranker.json · invalid`,
    },
  ]);
});

it("shows them in the operating attention report", async () => {
  // The report is what reads the records: without it, they are read by nothing.
  const { root } = await repository();
  await left(
    root,
    "file-reads",
    record("file-reads", { code: "preparation_cache_write_failed", reason: "EACCES" }),
  );
  const { items } = await inspectOperatingAttention({ repositoryRoot: root });
  expect(JSON.stringify(items)).toContain("stopped_preparation_cache_write_failed");
  expect(JSON.stringify(items)).toContain("file-reads · the write failed with EACCES");
});
