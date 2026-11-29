import { describe, expect, it } from "vitest";

import { MAX_CLAIM_REASON_CHARACTERS } from "@lervo/adapter-contract";

import { shellWordsOf, withShellWords } from "../src/claim-shell-words.js";

describe("the shell words a refusal names", () => {
  it("are the words a shell intent's targets came from, once each, and none for a file tool", () => {
    expect(
      shellWordsOf({
        toolClass: "shell",
        detection: "parsed",
        targets: [
          { path: "/work/repo/1s/a/b", kind: "file", operand: "1s/a/b/" },
          { path: "/work/repo/src/a.ts", kind: "file", operand: "src/a.ts" },
          { path: "/work/repo/src/a.ts", kind: "file", operand: "src/a.ts" },
        ],
      }),
    ).toEqual(["1s/a/b/", "src/a.ts"]);
    expect(
      shellWordsOf({
        toolClass: "file",
        detection: "exact",
        targets: [{ path: "/work/repo/src/a.ts", kind: "file" }],
      }),
    ).toEqual([]);
  });

  it("close the message, so a script read as a path is visible (issue #746)", () => {
    expect(withShellWords("Lervo stopped this write.", ["1s/a/b/", "src/a.ts"])).toBe(
      "Lervo stopped this write. Lervo read `1s/a/b/` and `src/a.ts` in the command as paths.",
    );
    expect(withShellWords("Lervo stopped this write.", [])).toBe("Lervo stopped this write.");
  });

  it("stay whole when the message is long, shortening what comes before them", () => {
    const long = withShellWords("x".repeat(MAX_CLAIM_REASON_CHARACTERS), ["1s/a/b/"]);
    expect(long).toHaveLength(MAX_CLAIM_REASON_CHARACTERS);
    expect(long.endsWith("… Lervo read `1s/a/b/` in the command as paths.")).toBe(true);
  });
});
