import { readFile } from "node:fs/promises";

import { afterAll, expect, it } from "vitest";

import { runForms } from "./ci-proof-forms.ts";
import { readPrepared } from "./ci-proof-prepared.mjs";

afterAll(async () => {
  // The record holds what a test file's own last hook runs, too.
  const { ranLast } = await import("./ci-proof-last.mjs");
  ranLast();
});

it("reads a file itself", async () => {
  const text = await readFile(new URL("./ci-proof-second.fixture.mjs", import.meta.url), "utf8");
  expect(text).toContain("again");
});

it("runs every form", async () => {
  expect(await runForms()).toBeGreaterThan(0);
});

it("starts from a prepared folder", async () => {
  expect(await readPrepared()).toBe("prepared");
});
