import { ESLint, RuleTester } from "eslint";
import { resolve } from "node:path";
import tseslint from "typescript-eslint";
import { afterAll, describe, expect, it } from "vitest";

import { nameTheLocaleRule } from "../lib/eslint-one-order-rule.mjs";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester({ languageOptions: { parser: tseslint.parser } });
const order = [{ messageId: "order" }];

ruleTester.run("name-the-locale", nameTheLocaleRule, {
  valid: [
    "names.sort(inOneOrder);",
    'names.sort((a, b) => a.localeCompare(b, "en"));',
    'a.localeCompare(b, "en", { sensitivity: "accent" });',
    'const names = new Intl.Collator("en");',
    'text.toLocaleLowerCase("und"); text.toLowerCase();',
    'new Intl.Segmenter("und");',
  ],
  invalid: [
    { code: "names.sort((a, b) => a.localeCompare(b));", errors: order },
    { code: "a?.localeCompare(b);", errors: order },
    { code: 'a.localeCompare(b, undefined, { sensitivity: "accent" });', errors: order },
    { code: "new Intl.Collator();", errors: order },
    { code: "Intl.Collator(undefined, { numeric: true });", errors: order },
    {
      code: "text.toLocaleLowerCase();",
      errors: [{ messageId: "letterCase", data: { plain: "toLowerCase" } }],
    },
    {
      code: "text.toLocaleUpperCase(undefined);",
      errors: [{ messageId: "letterCase", data: { plain: "toUpperCase" } }],
    },
  ],
});

describe("where the rule applies", () => {
  const root = resolve(import.meta.dirname, "../../..");
  const eslint = new ESLint({ cwd: root });
  const applies = async (path) =>
    (await eslint.calculateConfigForFile(resolve(root, path)))?.rules?.[
      "lervo-one-order/name-the-locale"
    ]?.[0] === 2;

  it("holds the code that hashes, stores, and generates", async () => {
    for (const path of [
      "packages/repository-knowledge/src/scanner.ts",
      "apps/cli/src/index.ts",
      "apps/node-runtime/src/index.ts",
      "scripts/release/lib/release-notes.mjs",
    ])
      expect([path, await applies(path)]).toEqual([path, true]);
  });

  it("leaves screens to the reader's language, and tests alone", async () => {
    for (const path of [
      "apps/ade/src/features/workspaces/model/decisions.ts",
      "packages/ui/src/index.ts",
      "scripts/quality/test/eslint-one-order-rule.test.mjs",
    ])
      expect([path, await applies(path)]).toEqual([path, false]);
  });
});
