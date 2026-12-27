// Each refusal of `lervo work` gives its own reason: the catalog holds the texts under the codes.
import { expect, it } from "vitest";

import { refusalText } from "../src/work-command-text.js";

it.each([
  ["work_circle", "wait for itself"],
  ["work_ended", "already ended"],
] as const)("says for %s that the work would or did %s", (code, reason) => {
  expect(refusalText(code, [])).toContain(reason);
});
