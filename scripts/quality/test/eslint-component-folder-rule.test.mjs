import { join, resolve } from "node:path";

import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { afterAll, describe, it } from "vitest";

import { componentFolderRule } from "../lib/eslint-component-folder-rule.mjs";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

// The rule reads names and places only, so the repository need not exist.
const root = resolve("/repository");
const at = (path) => join(root, path);
const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const view = (path) => at(`apps/ade/src/features/a/view/${path}`);
ruleTester.run("component-folder", componentFolderRule(root), {
  valid: [
    {
      code: 'import styles from "./Frame.module.css";\nconst Bar = () => <i />;\nexport function Frame() { return <Bar />; }',
      filename: at("apps/ade/src/app/Frame/Frame.tsx"),
    },
    {
      code: "export const Row = memo(function Row() { return <i />; });",
      filename: view("Row/Row.tsx"),
    },
    // The module that loads a component's chunk late stands beside it.
    {
      code: "export function preloadSheet() {}\nexport function Sheet() { return <i />; }",
      filename: view("Sheet/LazySheet.tsx"),
    },
    // A helper is no component, whatever it renders or wherever it sits.
    { code: "export const useMentions = () => <i />;", filename: view("Composer/mentions.tsx") },
    { code: "export const inline = () => <i />;", filename: view("markdown/inline.tsx") },
    { code: "export const Over = Context.Provider;", filename: view("over-context.ts") },
    { code: "export class Cache {}", filename: at("apps/ade/src/features/a/model/cache.ts") },
    {
      code: 'export { Row } from "./view/Row/Row";',
      filename: at("apps/ade/src/features/a/index.ts"),
    },
    { code: 'import lines from "../lines.module.css";', filename: view("Row/row-height.ts") },
    // The rule's own places only: the shared package keeps its shape rule.
    { code: "export const Icon = () => <i />;", filename: at("packages/ui/src/icons/icons.tsx") },
  ],
  invalid: [
    // The owner's case of 2026-12-26: a component of one file is in a folder too.
    {
      code: "export function FrameBox() { return <i />; }",
      filename: at("apps/ade/src/app/FrameBox.tsx"),
      errors: [{ messageId: "outsideFolder" }],
    },
    {
      code: "export const Late = lazy(() => import('./x'));",
      filename: view("late.tsx"),
      errors: [{ messageId: "outsideFolder" }],
    },
    {
      code: "function Row() { return <i />; }\nexport { Row };",
      filename: view("Row/index.tsx"),
      errors: [{ messageId: "outsideFolder" }],
    },
    {
      code: "const Row = () => <i />;\nexport default Row;",
      filename: view("List/Row.tsx"),
      errors: [{ messageId: "outsideFolder" }],
    },
    {
      code: "export function A() { return <i />; }\nexport const B = () => <i />;",
      filename: at("packages/catalog/src/A/A.tsx"),
      errors: [{ messageId: "manyComponents", data: { file: "A.tsx", count: 2, names: "A, B" } }],
    },
    {
      code: "const Demo = () => <i />;\nexport const entries = [{ render: Demo }];",
      filename: at("packages/catalog/src/entries.tsx"),
      errors: [{ messageId: "hiddenComponent" }],
    },
    {
      code: "export const at = 1;",
      filename: view("Row/parts/at.ts"),
      errors: [{ messageId: "nestedFile" }],
    },
    {
      code: 'import styles from "../Row.module.css";\nexport function Row() { return <i />; }',
      filename: view("Row/Row.tsx"),
      errors: [{ messageId: "foreignStylesheet" }],
    },
  ],
});
