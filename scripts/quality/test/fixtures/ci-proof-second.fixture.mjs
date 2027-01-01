import { expect, it } from "vitest";

import { runForms } from "./ci-proof-forms.ts";
import { readPrepared } from "./ci-proof-prepared.mjs";

it("runs the same functions again", async () => {
  expect(await runForms()).toBeGreaterThan(0);
});

it("starts from a prepared folder", async () => {
  expect(await readPrepared()).toBe("prepared");
});
