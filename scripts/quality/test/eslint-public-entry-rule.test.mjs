import { join, resolve } from "node:path";

import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { afterAll, describe, it } from "vitest";

import { publicEntryRule } from "../lib/eslint-public-entry-rule.mjs";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const root = resolve("/repository");
const at = (path) => join(root, path);
/** The indexes of the repository, which need not exist. */
const INDEXES = new Map(
  Object.entries({
    "apps/ade/src/features/a/index.ts":
      'export * from "./model";\nexport { Row, Inner as Shown } from "./view/Row";',
    "apps/ade/src/features/a/model/index.ts": 'export { type Kept, useKept } from "./kept";',
    "apps/ade/src/ports/index.ts": 'export { Adapters } from "./context";',
  }).map(([path, text]) => [at(path), text]),
);
const ruleTester = new RuleTester({ languageOptions: { parser: tseslint.parser } });
const filename = at("apps/ade/test/harness/rows/main.tsx");
const from = (names, path) => `import ${names} from "../../../src/${path}";`;

ruleTester.run(
  "through-entry",
  publicEntryRule(root, (path) => INDEXES.get(path) ?? null),
  {
    valid: [
      from("{ Row }", "features/a"),
      from("{ useKept }", "features/a/model"),
      from("{ Adapters }", "ports"),
      // What no index gives out, a test reads where it is.
      from("{ step }", "features/a/model/kept"),
      from("{ Cell }", "features/a/view/Cell"),
      from("{ View }", "features/without-model-entry/model/store"),
      from("{ Sidebar }", "app/Sidebar"),
      'import { Row } from "@lervo/ui";',
    ].map((code) => ({ code, filename })),
    invalid: [
      [from("{ Row }", "features/a/view/Row"), "Row", "features/a"],
      [from("{ Row as Line, Cell }", "features/a/view/Row/Row"), "Row", "features/a"],
      [from("{ Inner }", "features/a/view/Row"), "Inner", "features/a"],
      [from("{ useKept, step }", "features/a/model/kept"), "useKept", "features/a/model"],
      [from("type { Kept }", "features/a/model/kept"), "Kept", "features/a/model"],
      [from("{ Adapters }", "ports/context"), "Adapters", "ports"],
    ].map(([code, names, entry]) => ({
      code,
      filename,
      errors: [{ messageId: "throughEntry", data: { names, entry: join("apps/ade/src", entry) } }],
    })),
  },
);
