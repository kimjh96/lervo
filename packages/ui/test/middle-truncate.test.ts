import { describe, expect, it } from "vitest";

import { fittedStart, pathParts } from "../src/MiddleTruncate/MiddleTruncate";

// A mono face: every character, the ellipsis included, is 8 px wide.
const mono = (text: string) => [...text].length * 8;

describe("middle truncation", () => {
  it("keeps the slash with the file's own name", () => {
    expect(pathParts("packages/ui/src/Sheet/Sheet.tsx")).toEqual({
      head: "packages/ui/src/Sheet",
      tail: "/Sheet.tsx",
    });
    expect(pathParts("README.md")).toEqual({ head: "", tail: "README.md" });
  });

  it("cuts the folders to whole characters and an ellipsis that fit", () => {
    expect(fittedStart("apps/ade/src", 96, mono)).toBe("apps/ade/src");
    // 50 px holds six whole characters: five and the ellipsis, never part of a seventh.
    expect(fittedStart("apps/ade/src", 50, mono)).toBe("apps/…");
    expect(fittedStart("apps/ade/src", 6, mono)).toBe("…");
  });
});
