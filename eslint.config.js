import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import eslintConfigPrettier from "eslint-config-prettier/flat";
import jsxA11y from "eslint-plugin-jsx-a11y";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import ts from "typescript";
import tseslint from "typescript-eslint";

import { errorCausePlugin } from "./scripts/quality/lib/eslint-error-cause-rule.mjs";
import { adeMotionPlugin } from "./scripts/quality/lib/eslint-ade-motion-rule.mjs";
import { componentFolderPlugin } from "./scripts/quality/lib/eslint-component-folder-rule.mjs";
import { designSystemPlugin } from "./scripts/quality/lib/eslint-design-system-rule.mjs";
import { jsxLiteralPlugin } from "./scripts/quality/lib/eslint-jsx-literal-rule.mjs";
import { oneOrderPlugin } from "./scripts/quality/lib/eslint-one-order-rule.mjs";
import { providerSchemaPlugin } from "./scripts/quality/lib/eslint-provider-schema-any-rule.mjs";
import { publicEntryPlugin } from "./scripts/quality/lib/eslint-public-entry-rule.mjs";

/** The production source ADR-0608's typed rule reads. */
const PROVIDER_SOURCE = "{apps,packages}/*/src/**/*.ts";

/**
 * What the root `tsconfig.json` program leaves out. A file it leaves out cannot be linted against
 * it, so these globs decide which source the rule reads through the root program and which through
 * the file's own tsconfig; a glob added to the exclude moves its files with it.
 */
const rootProgramExcludes =
  ts.readConfigFile(`${import.meta.dirname}/tsconfig.json`, ts.sys.readFile).config.exclude ?? [];

/** ADR-0608's typed rule, the same wherever its program comes from. */
const providerSchemaRule = {
  plugins: { "lervo-provider-schema": providerSchemaPlugin },
  rules: { "lervo-provider-schema/no-any-provider-schema": "error" },
};

/**
 * Only `@lervo/session-host-contract` among the Lervo packages reaches the ADE interface, beside
 * its design system, `@lervo/ui` and `@lervo/design-tokens` (ADR-0742).
 */
const adeLervoImports = {
  group: ["@lervo/*", "!@lervo/session-host-contract", "!@lervo/ui", "!@lervo/design-tokens"],
  message:
    "The ADE interface reaches Lervo only through @lervo/session-host-contract, and its design system through @lervo/ui and @lervo/design-tokens.",
};

/**
 * ADE convention, "Layers": dependencies point inward. Models depend on ports and the contract,
 * views reach other features through their `index.ts`, only the composition root builds I/O
 * adapters, and `ports/`, `platform/`, and the design system packages know no feature. Tests, the
 * headless checks' pages among them, import the module they test, so `apps/ade/test` is the one
 * place outside a feature that reads its inside.
 */
function adeLayerRules() {
  // A group is a list of gitignore-style paths, or a regular expression for a shape the paths
  // cannot express.
  const restriction = ([match, message]) =>
    match instanceof RegExp ? { regex: match.source, message } : { group: match, message };
  const layer = (name, files, groups, paths = [], lervo = adeLervoImports) => ({
    name: `lervo/ade-layer-${name}`,
    files,
    rules: {
      "no-restricted-imports": ["error", { patterns: [lervo, ...groups.map(restriction)], paths }],
    },
  });
  // A package's source stays in its `src/`; the shape rule keeps the rest of its paths.
  const outsideSource = [/^(?:\.\.\/){2,}/u, "A design system module stays in its package's src/."];
  // A folder of another feature, however deep the importing module sits in its own: a component's
  // folder is one level deeper than its view. `../../model/x` names no feature, so it stays its own.
  const otherFeatureInternals = [
    /^(?:\.\.\/)+[^./][^/]*\/(?:model|view)(?:\/|$)/u,
    "Import another feature through its index.ts.",
  ];
  // A model reaches another feature through that feature's model entry, `<feature>/model`, since
  // the feature's index.ts also loads its views.
  const otherFeatureModelInternals = [
    ["../../*/model/**", "../../*/view", "../../*/view/**"],
    "Import another feature's model through its model entry, `<feature>/model`.",
  ];
  const otherFeatureIndex = [
    /^\.\.\/\.\.\/[^/]+$/u,
    "A model imports another feature through its model entry, `<feature>/model`; the feature's index.ts also loads its views.",
  ];
  const composition = [["**/app", "**/app/**"], "Only main.tsx depends on the composition root."];
  const ioAdapters = [
    [
      "**/platform/session-host",
      "**/platform/session-host/**",
      "**/platform/clipboard",
      "**/platform/notifications",
      "**/platform/storage",
      "**/platform/visibility",
    ],
    "Features reach I/O through ports; main.tsx builds the adapters.",
  ];
  const featureInternals = [
    [
      "**/features/*/model",
      "**/features/*/model/**",
      "**/features/*/view",
      "**/features/*/view/**",
    ],
    "Import a feature through its index.ts.",
  ];
  return [
    // Every place of the ADE that no layer below names and that holds no tests.
    layer(
      "outside-features",
      ["apps/ade/*.{ts,tsx}", "apps/ade/!(test)/**/*.{ts,tsx}"],
      [featureInternals],
    ),
    layer(
      "features",
      ["apps/ade/src/features/**/*.{ts,tsx}"],
      [otherFeatureInternals, composition, ioAdapters],
    ),
    layer(
      "views",
      ["apps/ade/src/features/*/view/**/*.{ts,tsx}"],
      [otherFeatureInternals, composition, ioAdapters],
      [
        {
          name: "zustand",
          importNames: ["create", "createStore"],
          message:
            'A view creates no store; state belongs to its feature\'s model (ADE convention, "Encapsulation"). Presentation state that performs no I/O says so in an inline exception.',
        },
      ],
    ),
    layer(
      "models",
      ["apps/ade/src/features/*/model/**/*.{ts,tsx}"],
      [
        otherFeatureModelInternals,
        otherFeatureIndex,
        composition,
        [
          ["**/platform", "**/platform/**", "@lervo/ui", "**/view", "**/view/**"],
          "Models perform no I/O and render nothing; effects enter through ports.",
        ],
        [["react-intl", "react-dom", "@tauri-apps/*"], "Models perform no I/O and render nothing."],
      ],
    ),
    layer("app", ["apps/ade/src/app/**/*.{ts,tsx}"], [featureInternals]),
    layer(
      "ports",
      ["apps/ade/src/ports/**/*.{ts,tsx}"],
      [
        [
          [
            "**/features",
            "**/features/**",
            "**/app",
            "**/app/**",
            "**/platform",
            "**/platform/**",
            "@lervo/ui",
          ],
          "Ports depend only on the contract.",
        ],
      ],
    ),
    layer(
      "platform",
      ["apps/ade/src/platform/**/*.{ts,tsx}"],
      [
        [
          ["**/features", "**/features/**", "**/app", "**/app/**", "@lervo/ui"],
          "Adapters implement ports and know no feature.",
        ],
      ],
    ),
    // The catalog is its own package (ADR-0760): it shows the shared components and tokens, and
    // nothing of the ADE.
    layer("catalog", ["packages/catalog/src/**/*.{ts,tsx}"], [outsideSource], [], {
      group: ["@lervo/*", "!@lervo/ui", "!@lervo/design-tokens"],
      message:
        "The catalog shows the design system only; it imports @lervo/ui and @lervo/design-tokens among the Lervo packages.",
    }),
    layer("ui", ["packages/ui/src/**/*.{ts,tsx}"], [outsideSource], [], {
      group: ["@lervo/*", "!@lervo/design-tokens"],
      message:
        "Shared primitives know nothing about Lervo concepts; @lervo/ui imports only @lervo/design-tokens among the Lervo packages.",
    }),
    layer("design-tokens", ["packages/design-tokens/src/**/*.ts"], [outsideSource], [], {
      group: ["@lervo/*"],
      message: "The tokens depend on no workspace package.",
    }),
  ];
}

export default defineConfig(
  globalIgnores(
    [
      "**/node_modules/**",
      "**/dist/**",
      "coverage/**",
      ".lervo/data/**",
      ".lervo/generated/**",
      ".lervo/knowledge/**",
      ".lervo/state/**",
      ".claude/worktrees/**",
      "packages/session-host-contract/generated/**",
      "apps/ade/target/**",
    ],
    "Lervo generated and dependency artifacts",
  ),
  {
    name: "lervo/javascript",
    files: ["**/*.{js,mjs,cjs}"],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: "latest",
      globals: globals.node,
      sourceType: "module",
    },
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
    rules: {
      "no-control-regex": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          caughtErrors: "all",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          ignoreRestSiblings: true,
          varsIgnorePattern: "^_",
        },
      ],
      "prefer-const": ["error", { destructuring: "all", ignoreReadBeforeAssign: true }],
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[object.type='MetaProperty'][property.name='main']",
          message:
            "import.meta.main is undefined on Node 22.13, the engine floor; compare realpathSync(process.argv[1]) with fileURLToPath(import.meta.url).",
        },
      ],
    },
  },
  {
    name: "lervo/browser-assets",
    files: ["apps/hub/assets/**/*.js"],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    name: "lervo/typescript",
    files: ["**/*.ts"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      globals: globals.node,
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
    rules: {
      "no-control-regex": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
      "@typescript-eslint/no-empty-object-type": [
        "error",
        { allowInterfaces: "with-single-extends" },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          caughtErrors: "all",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          ignoreRestSiblings: true,
          varsIgnorePattern: "^_",
        },
      ],
      "prefer-const": ["error", { destructuring: "all", ignoreReadBeforeAssign: true }],
    },
  },
  {
    name: "lervo/error-fidelity",
    files: ["apps/*/src/**/*.ts", "packages/*/src/**/*.ts"],
    plugins: { lervo: errorCausePlugin },
    rules: {
      "lervo/require-caught-error-cause": "error",
    },
  },
  {
    // ADR-1178: a screen follows the language of the person who reads it; everything else gives one
    // answer in every process.
    name: "lervo/one-order",
    files: ["apps/*/src/**/*.ts", "packages/*/src/**/*.ts", "scripts/**/*.mjs"],
    ignores: ["apps/ade/**", "packages/ui/**", "**/test/**"],
    plugins: { "lervo-one-order": oneOrderPlugin },
    rules: { "lervo-one-order/name-the-locale": "error" },
  },
  {
    // ADR-0608: an `any` value may not stand where a provider output schema is expected. The rule
    // reads types, so only production source pays for a TypeScript program. It is the root
    // `tsconfig.json` program, whose `paths` resolve every `@lervo/*` import to its source as
    // `pnpm typecheck` does: a package's own tsconfig resolves them to built `dist` types, which
    // CI's lint never builds and a local lint may hold stale, so the brand went unseen.
    name: "lervo/provider-schema-any",
    files: [PROVIDER_SOURCE],
    ignores: rootProgramExcludes,
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: "./tsconfig.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    ...providerSchemaRule,
  },
  {
    // Source the root program leaves out, such as the ADE, reads through its own tsconfig, which
    // maps the few Lervo imports it has to source.
    name: "lervo/provider-schema-any-own-program",
    files: rootProgramExcludes.map((glob) => [glob, PROVIDER_SOURCE]),
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    ...providerSchemaRule,
  },
  {
    // One block for both owners: a later `no-restricted-syntax` would replace this one.
    name: "lervo/one-owner-calls",
    files: ["apps/*/src/**/*.ts", "packages/*/src/**/*.ts"],
    ignores: ["packages/sqlite-connection/src/**", "packages/bounded-process/src/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          // A connection must install its busy handler before any statement that can need a lock.
          selector: "NewExpression[callee.name='DatabaseSync']",
          message: "Open SQLite connections with openSqliteDatabase from @lervo/sqlite-connection.",
        },
        {
          // Node's own limit loses an answer when it passes while this process is blocked (ADR-0892).
          selector:
            "Program:has(ImportDeclaration[source.value='node:child_process'] ImportSpecifier[imported.name='execFile']) Property[key.name='timeout']",
          message: "Run a process with a time limit through execFile from @lervo/bounded-process.",
        },
        {
          // The default writer version has one owner; a copied literal would outlive a change to it.
          selector:
            "LogicalExpression[operator='??'][right.type='Literal']:matches([left.property.name='writableEventSchemaVersion'], [left.expression.property.name='writableEventSchemaVersion'], [left.name='writableEventSchemaVersion'])",
          message:
            "Read the default event writer version with writerEventSchemaVersion from @lervo/event-contract.",
        },
        {
          // The version a feature starts at has a name in the contract; a bare number hides which one.
          selector:
            "BinaryExpression[operator=/^[<>]=?$/]:matches([left.type='Literal'], [right.type='Literal']):matches([left.callee.name='writerEventSchemaVersion'], [right.callee.name='writerEventSchemaVersion'], [left.property.name='selectedEventSchemaVersion'], [right.property.name='selectedEventSchemaVersion'])",
          message:
            "Compare the event writer version with the named version from @lervo/event-contract.",
        },
      ],
    },
  },
  {
    name: "lervo/test-fixtures",
    files: ["**/*.test.{js,mjs,cjs,ts}", "**/test/**/*.{js,mjs,cjs,ts}"],
    rules: {
      "no-useless-escape": "off",
      "require-yield": "off",
    },
  },
  {
    name: "lervo/self-referential-runtime-test-fixtures",
    files: [
      "apps/node-runtime/test/managed-provider-runtime.test.ts",
      "apps/node-runtime/test/runtime.test.ts",
    ],
    rules: {
      "prefer-const": "off",
    },
  },
  {
    // ADR-0742: any workspace reaches a design system package only through its exports map.
    name: "lervo/design-system-imports",
    files: ["**/*.{js,mjs,cjs,ts,tsx}"],
    plugins: { "lervo-design-system": designSystemPlugin },
    rules: { "lervo-design-system/no-deep-import": "error" },
  },
  {
    // ADR-0742: one folder per component, reached through its index.ts.
    name: "lervo/design-system-shape",
    files: ["packages/ui/src/**/*.{ts,tsx}", "packages/design-tokens/src/**/*.ts"],
    rules: { "lervo-design-system/package-shape": "error" },
  },
  {
    // ADE convention: the React interface runs in a webview, keeps interface text in message
    // catalogs, uses accessible native controls, and never imports Lervo packages directly.
    name: "lervo/ade-interface",
    files: [
      "apps/ade/**/*.{ts,tsx}",
      "packages/ui/**/*.{ts,tsx}",
      "packages/catalog/**/*.{ts,tsx}",
    ],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      jsxA11y.flatConfigs.recommended,
    ],
    languageOptions: {
      globals: globals.browser,
      parser: tseslint.parser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
    plugins: { "lervo-jsx": jsxLiteralPlugin },
    rules: {
      "lervo-jsx/no-jsx-literals": "error",
      "no-restricted-imports": [
        "error",
        {
          patterns: [adeLervoImports],
        },
      ],
    },
  },
  ...adeLayerRules(),
  {
    // ADE convention, "Component folders": each component of the interface, the catalog, and
    // `@lervo/ui` has a folder of its own. The icon set is the one file that draws many, all of one
    // shape (ADE convention, "Lervo design system packages", "Folders").
    name: "lervo/component-folder",
    files: [
      "apps/ade/src/**/*.{ts,tsx}",
      "packages/catalog/src/**/*.{ts,tsx}",
      "packages/ui/src/**/*.{ts,tsx}",
    ],
    ignores: ["packages/ui/src/icons/icons.tsx"],
    plugins: { "lervo-component-folder": componentFolderPlugin },
    rules: { "lervo-component-folder/component-folder": "error" },
  },
  {
    // ADE convention, "Component folders": a check's page draws the app's components and never
    // rebuilds one from its stylesheet.
    name: "lervo/harness-stylesheet",
    files: ["apps/ade/test/harness/**/*.{ts,tsx}"],
    plugins: { "lervo-component-folder": componentFolderPlugin },
    rules: { "lervo-component-folder/harness-stylesheet": "error" },
  },
  {
    // ADE convention, "Features in the UI": a check's page reads the inside of a feature only for
    // what the feature gives nobody else.
    name: "lervo/harness-public-entry",
    files: ["apps/ade/test/harness/**/*.{ts,tsx}"],
    plugins: { "lervo-public-entry": publicEntryPlugin },
    rules: { "lervo-public-entry/through-entry": "error" },
  },
  {
    // ADE design system, "Screens compose; components style": a view takes its controls from
    // @lervo/ui, so their padding, ring, and states have one owner.
    name: "lervo/ade-controls",
    files: ["apps/ade/src/**/*.tsx"],
    plugins: { "lervo-design-system": designSystemPlugin },
    rules: { "lervo-design-system/no-raw-control": "error" },
  },
  {
    // The views that still draw a control the package lacks, each with the component it waits for
    // (Lervo ADE design system plan, "Composition audit", work pli_e4256ddc). The list only
    // shrinks: a view leaves it in the change that moves its last control.
    name: "lervo/ade-controls-pending",
    files: [
      // The disclosure row (pli_87b5af03).
      "apps/ade/src/features/conversation/view/ToolSummaryRow/ToolSummaryRow.tsx",
    ],
    rules: { "lervo-design-system/no-raw-control": "off" },
  },
  {
    // The catalog documents components with example text; it is not shipped interface copy.
    name: "lervo/ade-catalog",
    files: ["packages/catalog/src/**/*.tsx"],
    rules: { "lervo-jsx/no-jsx-literals": "off" },
  },
  {
    // ADE motion, "Coming and going": every element a view shows sometimes has a decided motion.
    name: "lervo/ade-motion",
    files: [
      "apps/ade/src/features/**/view/**/*.tsx",
      "apps/ade/src/app/**/*.tsx",
      "packages/ui/src/**/*.tsx",
    ],
    plugins: { "lervo-ade-motion": adeMotionPlugin },
    rules: { "lervo-ade-motion/declared-motion": "error" },
  },
  {
    // ADE motion, "Coming and going": a motion that is over is let go, so one module makes and
    // reads them all.
    name: "lervo/ade-met-motion",
    files: ["apps/ade/src/**/*.{ts,tsx}", "packages/ui/src/**/*.{ts,tsx}"],
    ignores: ["packages/ui/src/motion/ended.ts"],
    plugins: { "lervo-ade-motion": adeMotionPlugin },
    rules: { "lervo-ade-motion/met-motion": "error" },
  },
  {
    name: "lervo/ade-build-config",
    files: ["apps/ade/vite.config.ts", "packages/catalog/vite.config.ts"],
    languageOptions: {
      globals: globals.node,
    },
  },
  {
    ...eslintConfigPrettier,
    name: "lervo/prettier-compatibility",
  },
);
