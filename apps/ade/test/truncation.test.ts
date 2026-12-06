import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The truncation check is a plain build script without type declarations.
import { checkTruncation, truncationViolations } from "../scripts/check-truncation.mjs";

describe("the truncation check", () => {
  it("finds no path truncated at its end in the interface", async () => {
    expect(await checkTruncation(join(import.meta.dirname, "../../.."))).toEqual([]);
  });

  it("rejects a path rendered as text, and allows one passed to MiddleTruncate", () => {
    const source = `
      <span className={styles.hitPath}>{hit.path}</span>
      <span>{path}</span>
      <MiddleTruncate text={hit.path} title={path} />
      <span className={\`\${styles.path} x\`}>{name}</span>
    `;
    expect(truncationViolations(source, "x.tsx")).toEqual([
      "x.tsx: renders hit.path as text; a path truncates in the middle",
      "x.tsx: renders path as text; a path truncates in the middle",
    ]);
  });
});
