import { expect, it } from "vitest";

import { cutDiagnosticText } from "../src/index.js";

it("keeps text that fits its byte bound whole", () => {
  expect(cutDiagnosticText("가나", 6)).toBe("가나");
});

it("keeps the start of longer text, whole characters only, and marks the cut", () => {
  // Three bytes each, and three for the mark: one character fits in eight bytes.
  expect(cutDiagnosticText("가나다", 8)).toBe("가…");
  expect(cutDiagnosticText("cause then more", 9)).toBe("cause…");
});
