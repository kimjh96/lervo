import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { readUnreadIntegrationAttention } from "../src/unread-integration-attention.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function attention(content: string | null) {
  const root = await mkdtemp(join(tmpdir(), "lervo-unread-integration-"));
  roots.push(root);
  if (content !== null) {
    await mkdir(join(root, ".lervo/state/knowledge"), { recursive: true });
    await writeFile(join(root, ".lervo/state/knowledge/unread-integration-attempts.json"), content);
  }
  return readUnreadIntegrationAttention(root);
}

it("names the records that do not read and how many checkouts stay for them", async () => {
  expect(await attention(null)).toEqual([]);
  const note = { schemaVersion: 1, recordIds: ["itl_a"], total: 1, keptCheckouts: 2 };
  expect(await attention(JSON.stringify(note))).toEqual([
    {
      code: "integration_attempt_unreadable",
      command: expect.stringContaining("integration-attempts folder"),
      detail: "1 not readable, 2 checkouts kept: itl_a",
    },
  ]);
  expect(await attention(JSON.stringify({ ...note, total: 21 }))).toMatchObject([
    { detail: "21 not readable, 2 checkouts kept: itl_a and 20 more" },
  ]);
});

it("reports a record it cannot read as unknown, never as none", async () => {
  expect(await attention("{")).toMatchObject([
    { code: "integration_attempt_unreadable", detail: expect.stringContaining("unknown") },
  ]);
});
