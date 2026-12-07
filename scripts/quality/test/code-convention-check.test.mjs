import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it } from "vitest";

import { inspectCodeConventionReviews } from "../check-code-convention.mjs";

const temporaryRoots = [];

async function fixture(review) {
  const root = await mkdtemp(join(tmpdir(), "lervo-code-convention-"));
  temporaryRoots.push(root);
  await mkdir(join(root, "apps"), { recursive: true });
  await mkdir(join(root, "scripts"), { recursive: true });
  const source = `${Array.from({ length: 400 }, (_, index) => `export const value${index} = ${index};`).join("\n")}\n`;
  await writeFile(join(root, "apps/large.ts"), source);
  await writeFile(
    join(root, "scripts/code-convention-reviews.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        reviewLineThreshold: 400,
        reviews: review(source),
      },
      null,
      2,
    )}\n`,
  );
  return root;
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true })));
});

describe("code-convention structural review", () => {
  it("accepts an exact-hash review for a long production module", async () => {
    const root = await fixture((source) => [
      {
        path: "apps/large.ts",
        contentHash: `sha256:${createHash("sha256").update(source).digest("hex")}`,
        responsibility: "A single generated fixture boundary",
        rationale: "The declaration catalog is cohesive and has no independent executable concern.",
        disposition: "cohesive",
      },
    ]);
    const result = await inspectCodeConventionReviews({ repositoryRoot: root });
    expect(result.issues).toEqual([]);
  });

  it("rejects a missing review", async () => {
    const root = await fixture(() => []);
    const result = await inspectCodeConventionReviews({ repositoryRoot: root });
    expect(result.issues).toContain("apps/large.ts reached 400 lines without a structural review.");
  });

  it("rejects a stale content hash", async () => {
    const root = await fixture(() => [
      {
        path: "apps/large.ts",
        contentHash: `sha256:${"0".repeat(64)}`,
        responsibility: "A single generated fixture boundary",
        rationale: "The declaration catalog is cohesive and has no independent executable concern.",
        disposition: "cohesive",
      },
    ]);
    const result = await inspectCodeConventionReviews({ repositoryRoot: root });
    expect(result.issues).toContain("apps/large.ts changed after its structural review.");
  });

  it("reviews long Rust modules and skips the Cargo target directory", async () => {
    const root = await fixture((source) => [
      {
        path: "apps/large.ts",
        contentHash: `sha256:${createHash("sha256").update(source).digest("hex")}`,
        responsibility: "A single generated fixture boundary",
        rationale: "The declaration catalog is cohesive and has no independent executable concern.",
        disposition: "cohesive",
      },
    ]);
    const rust = `${Array.from({ length: 400 }, (_, index) => `const VALUE_${index}: u32 = ${index};`).join("\n")}\n`;
    await mkdir(join(root, "apps/ade/session-host/src"), { recursive: true });
    await mkdir(join(root, "apps/ade/target/debug/build/out"), { recursive: true });
    await writeFile(join(root, "apps/ade/session-host/src/large.rs"), rust);
    await writeFile(join(root, "apps/ade/target/debug/build/out/generated.rs"), rust);
    const result = await inspectCodeConventionReviews({ repositoryRoot: root });
    expect(result.issues).toEqual([
      "apps/ade/session-host/src/large.rs reached 400 lines without a structural review.",
    ]);
  });

  const facade = (from) =>
    [
      "// The package's public surface.",
      ...Array.from(
        { length: 200 },
        (_, index) => `export { value${index} } from "./${from}${index}.js";`,
      ),
      "/* Types travel with their values. */",
      ...Array.from({ length: 100 }, (_, index) => [
        "export {",
        `  type Shape${index},`,
        `} from './shape-${index}.js';`,
      ]).flat(),
      'export * from "./everything.js";',
      'export type * as protocol from "./protocol.js";',
      "",
    ].join("\n");

  it("needs no review for a long module of re-export statements only", async () => {
    const root = await fixture(() => []);
    for (const content of [
      facade("value-"),
      // Statements end where JavaScript ends them, with or without the `;`.
      `${facade("value-")}export { last } from "./last.js"\n`,
      `${facade("value-")}export { quoted } from "./x//*.js"; // */ ${"\u2028"}\n`,
      // A package by name, or a relative path that stays inside the repository.
      `${facade("value-")}export * from "@lervo/schemas";\nexport { a } from "../packages/a/src/a.js";\n`,
      // Node reads `%2e%2e` as `..`, so this one stays in the repository too.
      `${facade("value-")}export { b } from "./b/%2e%2e/b.js";\n`,
      // Down and back up again never climbs above the repository root.
      `${facade("value-")}export { c } from "./b/../../packages/c.js";\n`,
    ]) {
      await writeFile(join(root, "apps/large.ts"), content);
      const result = await inspectCodeConventionReviews({ repositoryRoot: root });
      expect(result.issues).toEqual([]);
      expect(result.files).toEqual([]);
    }
  });

  it("reviews a long facade again once it holds one statement that is not a re-export", async () => {
    const root = await fixture(() => []);
    for (const extra of [
      'import { value0 } from "./value-0.js";',
      "export const total = 1;",
      "export { value0 };",
      "export default value0;",
      'export { value0 } from "./value-0.js"; ++',
      // The parser still reads this as a re-export, but reports the missing `,`.
      'export { value0 value1 } from "./value-0.js";',
      // JavaScript ends a line comment at \r, U+2028, and U+2029 too.
      ...["\r", "\u2028", "\u2029"].map((end) => `// x${end}globalThis.ran = 1;`),
      // A comment opener inside a string is no comment.
      'export { a } from "./x/*"; globalThis.ran = 1; export { b } from "*/";',
      'export { a } from "./x//"; globalThis.ran = 1;',
      // A specifier that carries code, or names code no review of the repository reads.
      'export { ran } from "data:text/javascript,globalThis.ran=1;export const ran=1;";',
      'export * from "file:///tmp/x.mjs";',
      'export * from "https://example.com/x.mjs";',
      'export * from "/tmp/x.mjs";',
      'export * from "../../tmp/x.mjs";',
      // Node resolves a specifier as a URL: `%2e` is `.` and `\` is `/` there.
      'export { ran } from "./%2e%2e/%2e%2e/outside/x.mjs";',
      'export { ran } from "./.%2E/%2e./outside/x.mjs";',
      'export { ran } from "./..\\\\..\\\\outside/x.mjs";',
      // Climbing above the root and naming a way back in reaches outside code in any checkout
      // of another name, whatever the name.
      'export { ran } from "../../repository/x.mjs";',
      'export { ran } from "./../../repository/x.mjs";',
      `export { ran } from "../../${basename(root)}/x.mjs";`,
      'export { ran } from "../../a/x.mjs";',
      'export { ran } from "../../b/x.mjs";',
      'export { ran } from "../../../a/a/x.mjs";',
      'export * from "#internal";',
      'export * from "pkg/../../../tmp/x.mjs";',
      'export * from "./value-0.js" with { type: "javascript" };',
    ]) {
      await writeFile(join(root, "apps/large.ts"), `${facade("value-")}${extra}\n`);
      const result = await inspectCodeConventionReviews({ repositoryRoot: root });
      expect(result.issues, extra).toEqual([
        "apps/large.ts reached 505 lines without a structural review.",
      ]);
    }
  });

  it("refuses a review kept for a facade that no longer needs one", async () => {
    const root = await fixture(() => [
      {
        path: "apps/large.ts",
        contentHash: `sha256:${"0".repeat(64)}`,
        responsibility: "A package public surface",
        rationale: "The facade only re-exports the package's public contracts from their owners.",
        disposition: "cohesive",
      },
    ]);
    await writeFile(join(root, "apps/large.ts"), facade("value-"));
    const result = await inspectCodeConventionReviews({ repositoryRoot: root });
    expect(result.issues).toEqual([
      "apps/large.ts no longer requires a long-module structural review.",
    ]);
  });
});
