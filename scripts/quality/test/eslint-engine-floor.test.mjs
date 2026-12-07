import { resolve } from "node:path";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");

describe("engine floor syntax in JavaScript files", () => {
  it("rejects import.meta.main, which Node 22.13 leaves undefined", async () => {
    // On 2026-12-06 a token build script ran nothing on Node 22.13 and exited 0.
    const eslint = new ESLint({ cwd: root });
    const lint = async (code) =>
      (
        await eslint.lintText(code, { filePath: resolve(root, "scripts/engine-floor-probe.mjs") })
      )[0].messages.map((message) => message.ruleId);
    expect(await lint("export const entry = import.meta.main;\n")).toEqual([
      "no-restricted-syntax",
    ]);
    expect(await lint("export const entry = import.meta.url;\n")).toEqual([]);
  });
});
