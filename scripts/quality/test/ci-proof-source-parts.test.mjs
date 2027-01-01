import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { sourceParts } from "../lib/ci-proof-source-parts.mjs";

const FORMS = "scripts/quality/test/fixtures/ci-proof-forms.ts";

/** The parts as text that two versions of a file can be compared by. */
const shown = (text) => {
  const { functions, load, exports, modules } = sourceParts(FORMS, text);
  return JSON.stringify([[...functions].toSorted(), load, [...exports], [...modules]]);
};

describe("the parts of a source file (ADR-1228)", () => {
  let text;
  let parts;
  beforeAll(async () => {
    text = await readFile(resolve(import.meta.dirname, "../../..", FORMS), "utf8");
    parts = shown(text);
  });

  it("holds every value of the code, in whatever form its function is written", () => {
    const code = text.slice(text.indexOf("type Value"));
    const start = text.length - code.length;
    const values = [...code.matchAll(/\b\d+\b/gu)].map(({ index }) => start + index);
    expect(values).toHaveLength(18);
    const lost = values.filter(
      (at) => shown(`${text.slice(0, at)}7${text.slice(at + 1)}`) === parts,
    );
    expect(lost.map((at) => text.slice(at - 20, at + 20))).toEqual([]);
  });

  it("leaves out comments and types, and keeps a new function apart from the others", () => {
    expect(shown(text.replace("// Every form", "// Each form"))).toBe(parts);
    expect(shown(text.replace("readonly value: number };", "value: number };"))).toBe(parts);
    const before = sourceParts(FORMS, text);
    const after = sourceParts(FORMS, `${text}\nfunction later2() {\n  return 3;\n}\n`);
    for (const [name, own] of before.functions) expect(after.functions.get(name)).toBe(own);
    expect(after.load).toBe(before.load);
    expect(after.functions.has("later2")).toBe(true);
  });
});
