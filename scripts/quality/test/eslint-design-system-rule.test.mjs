import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { afterAll, describe, it } from "vitest";

import {
  noDeepImportRule,
  noRawControlRule,
  packageShapeRule,
} from "../lib/eslint-design-system-rule.mjs";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

// A repository with the three packages' manifests, so the rules read their exports maps, a component
// folder that holds a stylesheet of another name, and one that holds a subfolder.
const root = mkdtempSync(join(tmpdir(), "design-system-rule-"));
const manifest = (folder, exports) => {
  mkdirSync(join(root, "packages", folder), { recursive: true });
  writeFileSync(join(root, "packages", folder, "package.json"), JSON.stringify({ exports }));
};
manifest("ui", {
  ".": "./src/index.ts",
  "./base.css": "./src/base.css",
  "./motion.css": "./src/motion.css",
});
manifest("design-tokens", {
  ".": "./src/index.ts",
  "./tokens.css": "./src/tokens.css",
  "./tokens.json": "./tokens.json",
});
manifest("catalog", { ".": "./src/index.ts" });
for (const [folder, files] of [
  ["Button", ["Button.module.css"]],
  ["Card", ["Card.module.css", "CardEdge.module.css"]],
  ["scroll", ["scroll-edges.module.css"]],
  ["Sheet", ["Sheet.module.css"]],
  ["Sheet/parts", ["Edge.module.css"]],
]) {
  mkdirSync(join(root, "packages/ui/src", folder), { recursive: true });
  for (const file of files) writeFileSync(join(root, "packages/ui/src", folder, file), "");
}

const at = (path) => join(root, path);
const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

ruleTester.run("no-deep-import", noDeepImportRule(root), {
  valid: [
    { code: 'vi.mock("@lervo/ui", () => ({}));', filename: at("apps/ade/test/a.test.ts") },
    { code: 'mock("@lervo/ui/src/Button");', filename: at("apps/ade/test/a.test.ts") },
    { code: 'import { Button } from "@lervo/ui";', filename: at("apps/ade/src/app/App/App.tsx") },
    { code: 'import "@lervo/ui/motion.css";', filename: at("apps/ade/src/main.tsx") },
    {
      code: 'import tokens from "@lervo/design-tokens/tokens.json";',
      filename: at("packages/catalog/src/Catalog/foundations.tsx"),
    },
    { code: 'import { motion } from "@lervo/design-tokens";', filename: at("apps/site/src/a.ts") },
    // The site takes the catalog's entries by its root (ADR-0760).
    { code: 'import { entries } from "@lervo/catalog";', filename: at("apps/site/src/a.ts") },
    // A package's own tests and modules reach its files by relative paths.
    {
      code: 'import { moving } from "../src/motion/moving";',
      filename: at("packages/ui/test/a.test.ts"),
    },
    { code: 'import { Mark } from "../Mark";', filename: at("packages/ui/src/Button/Button.tsx") },
    { code: 'import { x } from "@lervo/uikit/a";', filename: at("apps/ade/src/a.ts") },
  ],
  invalid: [
    // On 2026-12-06 a deep path in a Vitest mock passed with no finding.
    {
      code: 'vi.mock("@lervo/ui/src/Button/Button", () => ({}));',
      filename: at("apps/ade/test/a.test.ts"),
      errors: [{ messageId: "deepName" }],
    },
    {
      code: 'await vi.importActual("../../../packages/ui/src/Button");',
      filename: at("apps/ade/test/a.test.ts"),
      errors: [{ messageId: "deepPath" }],
    },
    {
      code: 'import { Button } from "@lervo/ui/src/Button/Button";',
      filename: at("apps/ade/src/features/a/view/A.tsx"),
      errors: [{ messageId: "deepName" }],
    },
    {
      code: 'export * from "@lervo/design-tokens/src/motion";',
      filename: at("apps/site/src/index.ts"),
      errors: [{ messageId: "deepName" }],
    },
    {
      code: 'import { entries } from "@lervo/catalog/src/entries";',
      filename: at("apps/site/src/a.ts"),
      errors: [{ messageId: "deepName" }],
    },
    {
      code: 'const css = import("@lervo/ui/src/base.css");',
      filename: at("apps/ade/src/main.tsx"),
      errors: [{ messageId: "deepName" }],
    },
    {
      code: 'import { Button } from "../../../../packages/ui/src/Button";',
      filename: at("apps/ade/src/app/App/App.tsx"),
      errors: [{ messageId: "deepPath" }],
    },
    {
      // A package reaches the other by its name too.
      code: 'import { motion } from "../../../design-tokens/src/motion";',
      filename: at("packages/ui/src/motion/space.ts"),
      errors: [{ messageId: "deepPath" }],
    },
  ],
});

ruleTester.run("package-shape", packageShapeRule(root), {
  valid: [
    { code: 'export * from "./Button";', filename: at("packages/ui/src/index.ts") },
    {
      code: 'import { Mark } from "../Mark";\nimport styles from "./Button.module.css";',
      filename: at("packages/ui/src/Button/Button.tsx"),
    },
    { code: 'export { Button } from "./Button";', filename: at("packages/ui/src/Button/index.ts") },
    {
      code: 'import { place } from "./place-space";',
      filename: at("packages/ui/src/Presence/Presence.tsx"),
    },
    { code: "export const at = 1;", filename: at("packages/ui/src/Presence/place-space.ts") },
    { code: "it('renders', () => {});", filename: at("packages/ui/src/Button/Button.test.tsx") },
    {
      code: 'import styles from "./scroll-edges.module.css";',
      filename: at("packages/ui/src/scroll/scroll-edges.ts"),
    },
    {
      code: 'export { edges } from "./scroll-edges";',
      filename: at("packages/ui/src/scroll/index.ts"),
    },
    {
      code: 'import { moving } from "../src/motion/moving";',
      filename: at("packages/ui/test/a.test.ts"),
    },
    // The icon set is the one .tsx file a concern folder holds.
    { code: "export const Icon = () => null;", filename: at("packages/ui/src/icons/icons.tsx") },
    { code: "it('draws', () => {});", filename: at("packages/ui/src/icons/icons.test.tsx") },
  ],
  invalid: [
    {
      code: "export const a = 1;",
      filename: at("packages/ui/src/space.ts"),
      errors: [{ messageId: "flatFile" }],
    },
    {
      code: "export const Flat = () => null;",
      filename: at("packages/ui/src/Flat.tsx"),
      errors: [{ messageId: "flatFile" }],
    },
    {
      code: "export const motion = {};",
      filename: at("packages/design-tokens/src/motion.ts"),
      errors: [{ messageId: "flatFile" }],
    },
    {
      code: "export const Icon = () => null;",
      filename: at("packages/ui/src/Button/Icon.tsx"),
      errors: [{ messageId: "foreignComponent" }],
    },
    {
      code: "export const Badge = () => null;",
      filename: at("packages/ui/src/icons/Badge.tsx"),
      errors: [{ messageId: "componentOutsideFolder" }],
    },
    {
      code: "export const Edge = () => null;",
      filename: at("packages/ui/src/scroll/ScrollEdge.tsx"),
      errors: [{ messageId: "componentOutsideFolder" }],
    },
    // On 2026-12-06 a component in a component folder's subfolder passed with no finding.
    {
      code: "export const Other = () => null;",
      filename: at("packages/ui/src/Button/parts/Other.tsx"),
      errors: [{ messageId: "nestedFile", data: { file: "parts/Other.tsx", folder: "Button" } }],
    },
    {
      code: "export const at = 1;",
      filename: at("packages/ui/src/Button/parts/deep/at.ts"),
      errors: [{ messageId: "nestedFile", data: { file: "parts/deep/at.ts", folder: "Button" } }],
    },
    {
      code: 'export { Sheet } from "./Sheet";',
      filename: at("packages/ui/src/Sheet/index.ts"),
      errors: [{ messageId: "nestedFile", data: { file: "parts/", folder: "Sheet" } }],
    },
    {
      code: 'export { Card } from "./Card";',
      filename: at("packages/ui/src/Card/index.ts"),
      errors: [{ messageId: "foreignStylesheet" }],
    },
    {
      code: 'import styles from "./CardEdge.module.css";',
      filename: at("packages/ui/src/Card/Card.tsx"),
      errors: [{ messageId: "foreignStylesheet" }],
    },
    {
      code: 'import { Mark } from "../Mark/Mark";',
      filename: at("packages/ui/src/Button/Button.tsx"),
      errors: [{ messageId: "throughIndex" }],
    },
    {
      code: 'export * from "./Button/Button";',
      filename: at("packages/ui/src/index.ts"),
      errors: [{ messageId: "throughIndex" }],
    },
    {
      code: 'import styles from "../Button/Button.module.css";',
      filename: at("packages/ui/src/Card/Card.tsx"),
      errors: [{ messageId: "stylesheetOutside" }],
    },
  ],
});

ruleTester.run("no-raw-control", noRawControlRule, {
  valid: [
    { code: "const a = <Button variant='quiet' onClick={go}>Go</Button>;", filename: "a.tsx" },
    { code: "const a = <TextField value={v} onChange={set} />;", filename: "a.tsx" },
    { code: "const a = <label><span>Name</span></label>;", filename: "a.tsx" },
    { code: 'const a = createElement("span");', filename: "a.tsx" },
    { code: "const a = <Chip role='tab' tabIndex={0} onClick={go} />;", filename: "a.tsx" },
    { code: "const a = <div role='log' tabIndex={0} />;", filename: "a.tsx" },
    { code: "const a = <div tabIndex={-1} onKeyDown={go} />;", filename: "a.tsx" },
    { code: "const a = <ul onKeyDown={go} />;", filename: "a.tsx" },
    { code: "const a = <div contentEditable={false} />;", filename: "a.tsx" },
    { code: "const a = <div role={props.role} />;", filename: "a.tsx" },
  ],
  invalid: [
    {
      code: "const a = <button type='button' onClick={go}>Go</button>;",
      filename: "a.tsx",
      errors: [{ messageId: "rawControl", data: { element: "button" } }],
    },
    {
      code: "const a = <input value={v} />;",
      filename: "a.tsx",
      errors: [{ messageId: "rawControl", data: { element: "input" } }],
    },
    {
      code: "const a = <textarea rows={3} />;",
      filename: "a.tsx",
      errors: [{ messageId: "rawControl", data: { element: "textarea" } }],
    },
    {
      code: "const a = <select><option /></select>;",
      filename: "a.tsx",
      errors: [{ messageId: "rawControl", data: { element: "select" } }],
    },
    {
      code: "const a = <span role='button' tabIndex={0} onClick={go}>@Yuna</span>;",
      filename: "a.tsx",
      errors: [{ messageId: "rawControl", data: { element: 'span role="button"' } }],
    },
    {
      code: 'const a = <div role="button" tabIndex={0} onKeyDown={go} />;',
      filename: "a.tsx",
      errors: [{ messageId: "rawControl", data: { element: 'div role="button"' } }],
    },
    {
      code: "const a = <li role={kind} onClick={go} />;",
      filename: "a.tsx",
      errors: [{ messageId: "rawControl", data: { element: 'li role="…"' } }],
    },
    {
      code: "const a = <div contentEditable />;",
      filename: "a.tsx",
      errors: [{ messageId: "rawControl", data: { element: "div contentEditable" } }],
    },
    {
      code: "const a = <div tabIndex={0} onClick={go} />;",
      filename: "a.tsx",
      errors: [{ messageId: "rawControl", data: { element: "div tabIndex onClick" } }],
    },
    {
      code: 'const a = <span aria-hidden="true" onClick={go} />;',
      filename: "a.tsx",
      errors: [{ messageId: "rawControl", data: { element: "span onClick" } }],
    },
    {
      code: "const a = <div tabIndex={0} onPointerUp={go} />;",
      filename: "a.tsx",
      errors: [{ messageId: "rawControl", data: { element: "div tabIndex onPointerUp" } }],
    },
    {
      code: "const a = <li onMouseUp={go} />;",
      filename: "a.tsx",
      errors: [{ messageId: "rawControl", data: { element: "li onMouseUp" } }],
    },
    {
      code: 'const a = React.createElement("button", null);',
      filename: "a.tsx",
      errors: [{ messageId: "rawControl", data: { element: "button" } }],
    },
  ],
});
