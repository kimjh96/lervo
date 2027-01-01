import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { recordedJudgmentsDigest } from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it.each([
  "document-freshness-assessments.json",
  "document-route-classifications.json",
  "document-route-classification-violations.json",
])("differs once %s came, was written, could not be read, or went (ADR-1177)", async (name) => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-recorded-judgments-"));
  roots.push(root);
  const path = resolve(root, ".lervo/state/knowledge", name);
  await mkdir(dirname(path), { recursive: true });
  const none = await recordedJudgmentsDigest(root);
  await writeFile(path, "{}");
  const came = await recordedJudgmentsDigest(root);
  expect(await recordedJudgmentsDigest(root)).toBe(came);
  await writeFile(path, "[]");
  const written = await recordedJudgmentsDigest(root);
  // Its readers take no link, whatever that leads to.
  await rename(path, `${path}.moved`);
  await symlink(`${path}.moved`, path);
  expect(await recordedJudgmentsDigest(root)).not.toBe(written);
  await rm(path);
  await mkdir(path);
  const unread = await recordedJudgmentsDigest(root);
  expect(new Set([none, came, written, unread]).size).toBe(4);
  await rm(path, { recursive: true });
  expect(await recordedJudgmentsDigest(root)).toBe(none);
});
