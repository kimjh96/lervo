import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import {
  readWorkerProviderSelection,
  recordWorkerProviderSelection,
} from "../src/provider-cli-selection.js";

const FILE = ".lervo/state/knowledge/provider-cli-selection.json";
let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-provider-selection-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const identity = (version: string) =>
  ({
    provider: "claude",
    version,
    executableHash: `sha256:${"a".repeat(64)}`,
  }) as Parameters<typeof recordWorkerProviderSelection>[1];

it("writes the selection when it changes, not at every call", async () => {
  await recordWorkerProviderSelection(root, identity("1.0.0"));
  const { ino } = await stat(resolve(root, FILE));
  await recordWorkerProviderSelection(root, identity("1.0.0"));
  expect((await stat(resolve(root, FILE))).ino).toBe(ino);
  await recordWorkerProviderSelection(root, identity("2.0.0"));
  expect(await readWorkerProviderSelection(root)).toEqual({ provider: "claude", version: "2.0.0" });
});
