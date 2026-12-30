import { resolve } from "node:path";

import { ESLint, Linter } from "eslint";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const eslint = new ESLint({ cwd: root });
const RULE = "no-restricted-imports";

/**
 * What the repository's own layer rule says of one import in a file at a path of the conversation
 * feature. The rule runs by itself, since the repository's parser reads only files that exist.
 */
const findings = async (specifier, path) => {
  const filePath = resolve(root, "apps/ade/src/features/conversation", path);
  const { rules } = await eslint.calculateConfigForFile(filePath);
  return new Linter()
    .verify(`export * from "${specifier}";`, { rules: { [RULE]: rules[RULE] } })
    .map(({ message }) => message);
};

const inAde = (path) => resolve(root, "apps/ade", path);

describe("the ADE's layers", () => {
  it.each([
    ["../../agents/model", "view/probe.ts"],
    ["../../../agents/model", "view/Probe/probe.ts"],
    ["../../../agents/view/Probe/Probe", "view/Probe/probe.ts"],
  ])("rejects %s from %s, another feature's inside at any depth", async (specifier, filePath) => {
    expect(await findings(specifier, filePath)).toEqual([
      expect.stringContaining("Import another feature through its index.ts."),
    ]);
  });

  it.each([
    ["../model/probe", "view/probe.ts"],
    ["../../model/probe", "view/Probe/probe.ts"],
    ["../Other/Other", "view/Probe/probe.ts"],
    ["../../../agents", "view/Probe/probe.ts"],
  ])("accepts %s from %s", async (specifier, filePath) => {
    expect(await findings(specifier, filePath)).toEqual([]);
  });

  const inside = "src/features/conversation/view/Row";
  it.each([
    [`../../${inside}`, "harness/layout/probe.tsx"],
    [`../${inside}`, "tools/probe.ts"],
    ["./features/conversation/model/store", "src/probe.tsx"],
    ["../features/conversation/model", "src/chunks/probe.ts"],
    ["../../features/conversation/view/Row", "src/app/App/probe.tsx"],
  ])("rejects %s from %s, which holds no tests", async (specifier, path) => {
    expect(await findings(specifier, inAde(path))).toEqual([
      expect.stringContaining("Import a feature through its index.ts."),
    ]);
  });

  it.each([
    [`../../../${inside}`, "test/harness/layout/probe.tsx"],
    [`../${inside}`, "test/probe.test.ts"],
    ["./features/conversation", "src/probe.tsx"],
  ])("accepts %s from %s", async (specifier, path) => {
    expect(await findings(specifier, inAde(path))).toEqual([]);
  });
});
