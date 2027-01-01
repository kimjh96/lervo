import { expect, it } from "vitest";

import { runForms } from "./ci-proof-forms.ts";

it("runs the same functions again", async () => {
  expect(await runForms()).toBeGreaterThan(0);
});
