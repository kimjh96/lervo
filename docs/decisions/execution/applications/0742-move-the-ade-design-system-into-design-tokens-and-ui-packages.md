# ADR-0742: Move the ADE design system into design-tokens and ui packages

Status: `accepted`
Decision date: 2026-12-06
Amended by: [ADR-0760](0760-move-the-design-system-catalog-into-its-own-package.md) (the catalog moves into `@lervo/catalog`)
Supersedes: [ADR-0616](0616-keep-the-design-system-in-the-ade-until-the-site-reads-it.md) (the design system stays in the ADE until the site reads it)
Related: [ADR-0615](../../release/packaging/0615-version-the-ade-apart-from-the-cli.md)

## Context

ADR-0616 kept the [ADE design system](../../../specifications/execution/product-surfaces/ade-design-system.md) inside `apps/ade` until the introduction site's first page needed it. Its reason was that a package with one consumer would guess its boundary.

Since then the design system has grown, and its shape has started to cost more than a package would:

- `apps/ade/src/ui/` is one flat folder of 71 files:
  - 27 `.tsx` files: 26 components and the icon set. Of these, 25 components have a `.module.css` of the same name; `SuggestionList` and `icons` have none.
  - 16 `.ts` helpers for motion, placement, focus, scrolling, and dismissal. `layer-motion.ts`, `place-space.ts`, and `presence-layers.ts` are used only by `Presence`.
  - `ScrollEdges.module.css`, which no component owns: `scroll-edges.ts` applies it.
  - Two global stylesheets, `base.css` and `motion.css`.

  Nothing groups a component's files, and nothing says which of them are its public surface. Features import any of these files directly.

- The boundary that matters is already known. `src/ui/` imports only React, React DOM, the generated token outputs, and its own files, and the layer rules keep it that way. The site will render React with the same tokens. Moving later would still be a move, but every new component lands in the flat folder until then.
- Documentation and the introduction site are still planned. Both need one stable import surface for tokens and components, and one written convention for adding to them.

On 2026-12-06 the owner approved moving the design system into packages now, without waiting for the site (pli_e7be5a9b).

## Decision

### Two private workspace packages

- **`@lervo/design-tokens`** in `packages/design-tokens/` holds:
  - the DTCG token file, `tokens.json`, which stays the one source of values;
  - the generators, now `apps/ade/scripts/build-tokens.mjs` and `design-tokens.mjs`;
  - the generated outputs, now `tokens.css`, `motion.ts`, and `sizes.ts`, still committed;
  - the test that fails when a committed output is stale.
- **`@lervo/ui`** in `packages/ui/` holds the shared components and their helpers, now in `apps/ade/src/ui/`. It depends on `@lervo/design-tokens`, React, and React DOM, and on nothing else of Lervo.
- **What stays in the ADE.**
  - The catalog stays in `apps/ade/catalog/`. It renders with the ADE's window material and fonts, and its accessibility and coverage checks run against the ADE's build. It imports both packages by their roots.
  - The checks that scan component and feature source stay ADE scripts and also scan `packages/ui/src/`. These are the literal-value, motion, control, focus, settings, views, and elevation checks. They read the token file through the package's export.
- **Checks that name files.** Nine ADE scripts name moved files by path, in 21 places, such as `check-elevation`'s list of window and floating-card stylesheets. A set lookup that matches no file passes silently, so after a move such a check would stop checking without failing. Each check that names a file fails when that file does not exist, and a test shows it fail on a missing name. The move adds this before it changes any path.
- **Source, not a build.** Both packages export TypeScript and CSS source, and the consumer's bundler compiles them, as Vite and Vitest already do for the ADE. No `dist/` build is added, because no consumer needs compiled JavaScript. A consumer that does adds a build then.
- **Versioning.** Both packages are private and never published. The ADE's version line ([ADR-0615](../../release/packaging/0615-version-the-ade-apart-from-the-cli.md)) carries their changes. A change to either package is an ADE change, treated as a change under `apps/ade/` is:
  - The `paths` filters of `.github/workflows/ade.yml` and `ade-review.yml` list `packages/ui/**` and `packages/design-tokens/**`, so the ADE checks and the ADE review run on it.
  - `isInterfacePath` in `scripts/quality/lib/ade-review.mjs`, which decides that a changed file needs the ADE review checklist, matches `packages/ui/` and `packages/design-tokens/` beside `apps/ade/src/` and `apps/ade/catalog/`, still without tests. Without it the workflow would run on a package change and then find no interface file to review. Its test gains a package path on each side.
  - Its author adds an ADE release intent with `create-release-intent.mjs --target ade`, and review checks that it is there. No script requires an ADE intent today, for `apps/ade/` or for these packages: `pnpm release:completion:check` covers the CLI, and `check-ade-release` only compares the ADE's versions. This record adds no such check.

### One folder per component, one barrel per package

- Each component lives in a folder of its own name, such as `packages/ui/src/Button/`. The folder holds `Button.tsx`, `Button.module.css`, and `index.ts`. Its `index.ts` exports only what other modules use.
- Helpers live in folders named for their concern, such as `motion/`, `placement/`, or `focus/`, each with an `index.ts`. A helper that one component uses alone lives in that component's folder, beside its `.tsx`, and that folder's `index.ts` does not export it. `Presence/` holds `layer-motion.ts`, `place-space.ts`, and `presence-layers.ts` this way.
- Component folders are named in PascalCase, and concern folders in kebab-case. A stylesheet a helper applies lives in the helper's concern folder and is named for the helper: `ScrollEdges.module.css` becomes `scroll/scroll-edges.module.css`.
- Each package has one barrel, `src/index.ts`, which re-exports every folder's public surface.
- The only files directly in `src/` are the barrel and the package's global stylesheets. `@lervo/ui` has `base.css` and `motion.css`, and `@lervo/design-tokens` has the generated `tokens.css`.
- **Exports.** Each `package.json` `exports` map is the whole public surface. It lists the barrel as `.` and each global stylesheet by name. `@lervo/design-tokens` also exports `./tokens.json` for checks and for a site build that reads resolved values.

### Imports

- **Consumers** import each package by its root, such as `import { Button } from "@lervo/ui"`, or by a stylesheet its `exports` map lists. A path into a package, such as `@lervo/ui/src/Button/Button` or a relative path into `packages/`, is a deep import.
- **Inside a package**, a module imports another folder through that folder's `index.ts`, such as `../Mark`, never `../Mark/Mark`. It imports its own folder's files directly. A CSS module is imported only by a file in its own folder.
- **Stylesheets.** A stylesheet outside a package reaches it only through a stylesheet its `exports` map lists, by the package name, such as `@import "@lervo/design-tokens/tokens.css"`. No CSS `composes … from` names a file in another folder, because a component's classes are not its public surface. This holds inside the packages too: a component that needs another's look uses its exported component or prop. `WorkingAgents.module.css` composed `label` from `ui/WorkingLine.module.css`; the status line (pli_ecba4eb6) removes `WorkingAgents`, and `Waiting` renders the exported `SweepingWords`, so no such `composes` is left for the move to carry.
- **The HTML entry.** `index.html` links no stylesheet by a source path. Today it links `/src/ui/base.css`; after the move `src/main.tsx` imports `@lervo/ui/base.css`, as it imports `motion.css` today.
- **Layer rules.** In `eslint.config.js`, the packages take the place `ui/` and `design/` hold in `adeLayerRules`. They import no ADE module and no Lervo package other than `@lervo/design-tokens`. The ADE's `adeLervoImports` group allows `@lervo/ui` and `@lervo/design-tokens` beside `@lervo/session-host-contract`.

### Checks enforce the shape

ESLint, in the pre-push check and the Code quality run, fails on:

- a deep import into either package, from any workspace;
- a source file directly in a package's `src/`, other than the barrel;
- a `.tsx` file in a component folder, other than tests, whose name is not the folder's name, so each component folder holds one component;
- a CSS module in a component folder whose name is not the folder's name;
- an import of another folder's file instead of its `index.ts`, or of a CSS module from outside its folder.

`.ts` helpers in a component folder pass, because the import rule already keeps them private to it.

ESLint sees only JavaScript and TypeScript imports. Paths in stylesheets and HTML are checked by an ADE script, `check-design-paths`, which runs with every ADE check. It reads every `.css` and `.html` file under `apps/ade/` and both packages, and fails on:

- a CSS `composes … from` or `@import` that names a file in either package by a relative or source path;
- a CSS `composes … from` that names a file in another folder, inside a package or across packages;
- an `@import` of a package stylesheet that its `exports` map does not list;
- an HTML `link` or `script` whose path is in `src/ui/`, `src/design/`, or a package.

Each rule, in ESLint and in this script, has a test that shows it fail on such a file.

### Ownership

- The [design system specification](../../../specifications/execution/product-surfaces/ade-design-system.md) stays canonical for what each value and component means. The token file stays canonical for values.
- The Experience Designer decides token values and component design, and reviews changes to them.
- The ADE Engineer maintains both packages' code, their checks, and the convention, and reviews structural changes.
- Adding or removing a package export is a convention change, reviewed by both roles.

### Use by the site and documentation

- The site depends on both packages through the workspace and imports them by their roots. When it starts, `@lervo/design-tokens` adds the output the site reads, such as resolved values per mode as JSON, beside the CSS the ADE reads.
- If the site renders components, it renders those of `@lervo/ui`. Its live examples come from the catalog's entries.
- The documentation describes components from the specification and links the catalog. It does not copy values.

### A written convention

Before the move, a convention document records the folder structure, the barrels and exports, how to import, ownership, and use by the site and documentation. It also gives the steps to add a component. [The ADE convention](../../../foundation/ade-convention.md) links it in place of its `ui/` lines.

### Quality gates

ADR-0616's quality gates stand, with their paths moved:

- The literal-value check, the motion check, the catalog coverage test, and the generated-output test run with every ADE check.
- Each change to `packages/ui/`, the token file, or a screen's layout reruns the accessibility pass locally and compares the catalog with `main` in headless WebKit. The pull request records both.
- The accessibility pass also runs in the ADE workflow's layout job. Twelve of its findings reached `main` on 2026-12-06: ten file chips named by words they did not show, and two catalog demos wider than the smallest window at 200% zoom (pli_aecee9a7). That is the case in which this decision said the checks join CI. ADR-0616 kept them out because a WebKit download on every run cost too much; the layout job already downloads WebKit, so the pass adds only its own run time. The catalog comparison stays local: no regression it should have caught has reached `main`.

## Consequences

- A component's files sit together, and its public surface is one `index.ts`.
- Features and the catalog see the design system only through two package roots. ESLint rejects any other import path, and `check-design-paths` rejects any other stylesheet or HTML path. The site and the documentation get the same surface when they start.
- The move rewrites every import of `src/ui/` and `src/design/` in the ADE, which is about 60 source files, 30 script and test files, and the catalog. It lands as one change with no change in behavior.
- The specifications that name `src/ui/` or `src/design/` paths change in the same pull request: `ade-design-system.md`, `ade-visual-language.md`, `ade-motion/audit.md`, and `docs/evidence/quality/ignore-configuration-baseline.md`.
- **Order with other work that edits `src/ui/`.** The glass change (#1309) has merged. The status line above the reply card (pli_ecba4eb6) lands next, because the owner confirmed its mockup and asked for it before this move. The move follows it, and the fixes from the floating-surface audit (pli_54e83857) land after the move, in the packages. Any other change to `src/ui/` that merges first is rebased into the move.
- Source exports tie consumers to a bundler that compiles TypeScript and CSS modules. A consumer without one needs a build step first.
- An ADE release intent for a package change depends on its author and its review, as it does for `apps/ade/` today. A script that requires it is separate work.

## Verification

- Before the move:
  - the convention document exists and the ADE convention links it;
  - each ADE check that names a file fails when the file is missing, and a test shows it.
- After the move:
  - `pnpm --filter @lervo/ade check` passes, with the literal-value, motion, settings, views, control, focus, elevation, catalog, and generated-output checks reading from the packages;
  - `apps/ade/src/ui/` and `apps/ade/src/design/` no longer exist, and `git grep -E "src/(ui|design)/"` finds no path in scripts, stylesheets, `index.html`, or the specifications;
  - the `paths` filters of `ade.yml` and `ade-review.yml` list `packages/ui/**` and `packages/design-tokens/**`;
  - `isInterfacePath` returns true for a source file and a stylesheet in each package and false for a test in one, and `scripts/quality/test/ade-review.test.mjs` asserts each case;
  - the move's pull request carries an ADE release intent.
- ESLint rejects each case in "Checks enforce the shape", and `check-design-paths` rejects each stylesheet and HTML case. Each rule has a test that shows it fail on such a file.
- The ADE's layout and motion checks pass, and the catalog comparison with `main` shows no change.
- Real-app shots in light and dark, taken before and after the move, match.
  - Taken 2026-12-08 (pli_0084001f), in the ADE window at 1280 by 800 points: one debug shell build, whose `src-tauri` and session host the move left unchanged, served the interface of `0a581b90e`, just before #1343, then that of `f929eabe3` on `main`, over one scripted interface core, in light and in dark. One script opened four states in each window: the sidebar with three agents, a conversation, and the composer; the hire menu; the hire sheet; and the hire sheet with the text caret hidden. The core advertises no agent commands, so the script first put the agents, four roles, and `agents.list` and `role.add` in the page's stores.
  - Before its first shot, each window recorded the working directory of the server on port 1420 and, from the page, the source path of every stylesheet Vite injected and the CSS-module class names in the DOM. The `0a581b90e` windows took `Button.module.css` from `apps/ade/src/ui/`, with 28 stylesheets from there and none from `packages/ui/`. The `f929eabe3` windows took it from `packages/ui/src/Button/`, with 29 from `packages/ui/` and none from `apps/ade/src/ui/`. The 80 class names hash to `f47f6fc2` before and `aba14d6e` after, and the composer's moved `InputCard` reads `_card_1kq30_4` before and `_card_1p7e9_4` after. As a control, each commit was served again in light, and every value matched its first window.
  - Seven of the eight pairs match pixel for pixel, the hire sheet without its caret in both modes included. In the light hire sheet with its caret, pixels differ by at most 6 of 255, all in the sidebar under the sheet's blurred backdrop, where the desktop shows through; the two windows of `f929eabe3` differ there too, by 1. It replaces the run of 2026-12-07 (pli_8736f4f3), which recorded nothing that told the interfaces apart.
