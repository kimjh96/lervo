import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { knowledgeStoreViewLocation } from "@lervo/repository-knowledge-runtime";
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
  await writeFile(join(root, FOLDER, `${cache}.${Date.parse(AT)}.json`), text);
}

const record = (cache: string, why: Record<string, unknown>) =>
  JSON.stringify({ schemaVersion: 1, unstored: { cache, ...why } });

it("names each cache that stopped preparations left unstored, with why and what to do", async () => {
  const { root } = await repository();
  expect(await readStoppedPreparationAttention([root])).toEqual([]);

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
  expect(await readStoppedPreparationAttention([root, root])).toEqual([
    {
      code: "stopped_preparation_cache_oversize",
      command: expect.stringMatching(/^report it to the Lervo maintainers/u) as string,
      detail: `corpus · it is 200 bytes, over the 100-byte bound · last tried at ${AT}`,
    },
    {
      code: "stopped_preparation_cache_write_failed",
      command: expect.stringMatching(/^let Lervo write .*ENOSPC/u) as string,
      detail: `file-reads · the write failed with ENOSPC · last tried at ${AT}`,
    },
    {
      code: "stopped_preparation_cache_directory_unsafe",
      command: expect.stringMatching(/^make .* a folder that is not a link/u) as string,
      detail: `source-units · its directory under .lervo/state is missing, not a directory, or a link · last tried at ${AT}`,
    },
    {
      code: "stopped_preparation_unread",
      command: expect.stringMatching(/is unknown$/u) as string,
      detail: `${join(root, FOLDER)}/ranker.${Date.parse(AT)}.json · invalid`,
    },
  ]);
});

it("reads the checkout that is asked beside the repository's own, and names its folder", async () => {
  const { root } = await repository();
  const checkout = join(root, "linked");
  await promisify(execFile)("git", ["-C", root, "worktree", "add", "-q", "-b", "linked", checkout]);
  const why = { code: "preparation_cache_write_failed", reason: "EACCES" };
  await left(root, "file-reads", record("file-reads", why));
  await left(checkout, "source-units", record("source-units", why));
  const { items } = await inspectOperatingAttention({
    repositoryRoot: root,
    checkoutRoot: checkout,
  });
  const shown = JSON.stringify(items);
  expect(shown).toContain(`file-reads · the write failed with EACCES`);
  expect(shown).toContain(`source-units · the write failed with EACCES`);
  expect(shown).toContain(join(checkout, ".lervo/state/knowledge/indexes/query-preparation"));
});

it("reads the view that the background document check runs in (ADR-1173)", async () => {
  const { root } = await repository();
  const { viewRoot } = knowledgeStoreViewLocation(root);
  const why = { code: "preparation_cache_write_failed", reason: "ENOSPC" };
  await left(viewRoot, "source-units", record("source-units", why));
  const { items } = await inspectOperatingAttention({ repositoryRoot: root });
  const shown = JSON.stringify(items);
  expect(shown).toContain("source-units · the write failed with ENOSPC");
  expect(shown).toContain(join(viewRoot, ".lervo/state/knowledge/indexes/query-preparation"));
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
