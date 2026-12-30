import { join, resolve } from "node:path";

import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { afterAll, describe, it } from "vitest";

import {
  componentFolderRule,
  harnessStylesheetRule,
} from "../lib/eslint-component-folder-rule.mjs";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

// The repository need not exist: every folder but `Bare/` is said to have an index.
const root = resolve("/repository");
const at = (path) => join(root, path);
const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const view = (path) => at(`apps/ade/src/features/a/view/${path}`);
ruleTester.run(
  "component-folder",
  componentFolderRule(root, (path) => !path.includes("Bare")),
  {
    valid: [
      {
        code: 'import styles from "./Frame.module.css";\nimport { Bar } from "../Bar";\nexport function Frame() { return <Bar />; }',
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
        code: 'export { Row } from "./view/Row";',
        filename: at("apps/ade/src/features/a/index.ts"),
      },
      { code: 'import lines from "../lines.module.css";', filename: view("Row/row-height.ts") },
      { code: 'import row from "./Row.module.css";', filename: view("Row/row-height.ts") },
      // What the exported component wraps is that component, under another name.
      {
        code: "function Row() { return <i />; }\nexport default memo(Row);",
        filename: view("Row/Row.tsx"),
      },
      {
        code: "function RowInner() { return <i />; }\nexport const Row = memo(RowInner) as typeof RowInner;",
        filename: view("Row/Row.tsx"),
      },
      {
        code: "export function Row() { return <i />; }\nexport default memo(Row);",
        filename: view("Row/Row.tsx"),
      },
      {
        code: "function RowInner() { return <i />; }\nexport { RowInner as Row };",
        filename: view("Row/Row.tsx"),
      },
      // A component without a name goes by its file's.
      { code: "export default function () { return <i />; }", filename: view("Row/Row.tsx") },
      { code: "export default () => 1;", filename: view("Row/count.ts") },
      // Names that point at each other end the search.
      { code: "const A = B;\nconst B = A;\nexport { A };", filename: view("a.ts") },
      // The rule's own places only.
      { code: "export const Demo = () => <i />;", filename: at("apps/ade/test/harness/demo.tsx") },
      {
        code: "const Inner = () => <i />;\nconst Middle = memo(Inner);\nexport const Row = memo(Middle);",
        filename: at("packages/ui/src/Row/Row.tsx"),
      },
    ],
    invalid: [
      // A private component beside the exported one takes a folder too, however small (pli_944d5e5e).
      {
        code: "const Bar = () => <i />;\nexport function Frame() { return <Bar />; }",
        filename: at("apps/ade/src/app/Frame/Frame.tsx"),
        errors: [{ messageId: "hiddenComponent", data: { file: "Frame.tsx", names: "Bar" } }],
      },
      {
        code: "function Row() { return <i />; }\nexport class Bound extends Component { render() { return <Row />; } }",
        filename: view("Bound/Bound.tsx"),
        errors: [{ messageId: "hiddenComponent", data: { file: "Bound.tsx", names: "Row" } }],
      },
      {
        code: "const Mark = memo(() => <i />);\nexport function OptionList() { return <Mark />; }",
        filename: at("packages/ui/src/OptionList/OptionList.tsx"),
        errors: [{ messageId: "hiddenComponent", data: { file: "OptionList.tsx", names: "Mark" } }],
      },
      {
        code: "export function A() { return <i />; }\nexport function B() { return <i />; }",
        filename: at("packages/ui/src/A/A.tsx"),
        errors: [{ messageId: "manyComponents", data: { file: "A.tsx", count: 2, names: "A, B" } }],
      },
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
        code: "export default memo(function Row() { return <i />; });",
        filename: view("x.tsx"),
        errors: [{ messageId: "outsideFolder", data: { name: "Row" } }],
      },
      {
        code: "export default function () { return <i />; }",
        filename: view("late-row.tsx"),
        errors: [{ messageId: "outsideFolder", data: { name: "LateRow" } }],
      },
      {
        code: "export const Row = memo(() => <i />) as X;",
        filename: view("x.tsx"),
        errors: [{ messageId: "outsideFolder", data: { name: "Row" } }],
      },
      {
        code: "export class Row extends Component {}",
        filename: view("x.tsx"),
        errors: [{ messageId: "outsideFolder", data: { name: "Row" } }],
      },
      {
        code: "export const Row = () => <i />;\nexport { Row as default };\ninterface Row {}",
        filename: view("x.tsx"),
        errors: [{ messageId: "outsideFolder", data: { name: "Row" } }],
      },
      {
        code: "const Demo = () => <i />;\ninterface Demo {}\nexport const entries = [Demo];",
        filename: view("x.tsx"),
        errors: [{ messageId: "hiddenComponent" }],
      },
      {
        code: "function Row() { return <i />; }\nexport { Row as default };",
        filename: view("x.tsx"),
        errors: [{ messageId: "outsideFolder", data: { name: "Row" } }],
      },
      // Another module's component of the same name exports nothing of this one's.
      {
        code: 'const Row = () => <i />;\nexport { Row } from "../Row";\nexport const rows = [Row];',
        filename: view("rows.tsx"),
        errors: [{ messageId: "hiddenComponent" }],
      },
      {
        code: "export default class extends React.PureComponent {}",
        filename: view("Row.tsx"),
        errors: [{ messageId: "outsideFolder", data: { name: "Row" } }],
      },
      {
        code: "function RowInner() { return <i />; }\nexport const Row = RowInner;",
        filename: view("x.tsx"),
        errors: [{ messageId: "outsideFolder", data: { name: "Row" } }],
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
        code: "export function Bare() { return <i />; }",
        filename: view("Bare/Bare.tsx"),
        errors: [{ messageId: "missingIndex", data: { name: "Bare" } }],
      },
      // Another folder is reached through its index, whichever of its files holds the name.
      ...[
        ['import { Row } from "../Row/Row";', "List/List.tsx"],
        ['import type { Words } from "../Row/row-words";', "List/words.ts"],
        ['export { Row } from "./Row/LazyRow";', "rows.ts"],
        ['const late = () => import("../Row/Row");', "List/late.ts"],
        ['import { Row } from "../Row/index";', "List/late.ts"],
      ].map(([code, file]) => ({
        code,
        filename: view(file),
        errors: [{ messageId: "throughIndex" }],
      })),
      {
        code: 'import styles from "../Row.module.css";\nexport function Row() { return <i />; }',
        filename: view("Row/Row.tsx"),
        errors: [{ messageId: "foreignStylesheet" }],
      },
      // A component's stylesheet is its own, though it lies in the right folder (pli_af7f0c8b).
      ...[
        ['import styles from "../List/List.module.css";', "Row/Row.tsx"],
        ['import styles from "./List/List.module.css";', "row-height.ts"],
        ['export { default } from "../List/List.module.css";', "Row/words.ts"],
        ['const late = () => import("../List/List.module.css");', "Row/late.ts"],
        ['import "../../../b/view/List/List.module.css";', "Row/late.ts"],
      ].map(([code, file]) => ({
        code,
        filename: view(file),
        errors: [
          { messageId: "borrowedStylesheet", data: { file: "List.module.css", name: "List" } },
        ],
      })),
      {
        code: 'import styles from "../Catalog/Catalog.module.css";',
        filename: at("packages/catalog/src/Type/sizes.ts"),
        errors: [{ messageId: "borrowedStylesheet" }],
      },
    ],
  },
);

const page = (path) => at(`apps/ade/test/harness/${path}`);
const sheet = "src/features/a/view/Row/Row.module.css";
ruleTester.run("harness-stylesheet", harnessStylesheetRule(root), {
  valid: [
    { code: 'import styles from "./page.module.css";', filename: page("rows/main.tsx") },
    { code: 'import "../../../src/app/global.css";', filename: page("rows/main.tsx") },
    {
      code: 'import { Row } from "../../../src/features/a/view/Row/Row";',
      filename: page("rows/main.tsx"),
    },
    // The app's own files answer to `component-folder`.
    { code: 'import styles from "./Row.module.css";', filename: view("Row/Row.tsx") },
  ],
  invalid: [
    `import row from "../../../${sheet}";`,
    `export { default } from "../../../${sheet}";`,
    `const row = import("../../../${sheet}");`,
    'import card from "@lervo/ui/src/Card/Card.module.css";',
  ].map((code) => ({
    code,
    filename: page("rows/main.tsx"),
    errors: [{ messageId: "ownersStylesheet" }],
  })),
});
