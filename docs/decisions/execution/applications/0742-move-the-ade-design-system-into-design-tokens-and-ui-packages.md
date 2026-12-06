# ADR-0742: Move the ADE design system into design-tokens and ui packages

Status: `accepted`
Decision date: 2026-12-06
Supersedes: [ADR-0616](0616-keep-the-design-system-in-the-ade-until-the-site-reads-it.md) (the design system stays in the ADE until the site reads it)
Related: [ADR-0615](../../release/packaging/0615-version-the-ade-apart-from-the-cli.md)

## Context

ADR-0616 kept the [ADE design system](../../../specifications/execution/product-surfaces/ade-design-system.md) inside `apps/ade` until the introduction site's first page needed it. Its reason was that a package with one consumer would guess its boundary.

Since then the design system has grown, and its shape has started to cost more than a package would:

- `apps/ade/src/ui/` is one flat folder of about 70 files. It holds 27 components, each split across a `.tsx` and a `.module.css`, and 19 helpers for motion, placement, focus, and dismissal. Nothing groups a component's files, and nothing says which of them are its public surface. Features import any of these files directly.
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
  - The checks that scan component and feature source stay ADE scripts and also scan `packages/ui/src/`. These are the literal-value, motion, control, focus, and elevation checks. They read the token file through the package's export.
- **Source, not a build.** Both packages export TypeScript and CSS source, and the consumer's bundler compiles them, as Vite and Vitest already do for the ADE. No `dist/` build is added, because no consumer needs compiled JavaScript. A consumer that does adds a build then.
- **Versioning.** Both packages are private and never published. The ADE's version line ([ADR-0615](../../release/packaging/0615-version-the-ade-apart-from-the-cli.md)) carries their changes. A change to either package is an ADE change: it needs an ADE release intent, and the ADE workflows' path filters include both packages.

### One folder per component, one barrel per package

- Each component lives in a folder of its own name, such as `packages/ui/src/Button/`. The folder holds `Button.tsx`, `Button.module.css`, and `index.ts`. Its `index.ts` exports only what other modules use.
- Helpers live in folders named for their concern, such as `motion/`, `placement/`, or `focus/`, each with an `index.ts`. A helper used by one component only lives in that component's folder.
- Each package has one barrel, `src/index.ts`, which re-exports every folder's public surface.
- The only files directly in `src/` are the barrel and the package's global stylesheets. `@lervo/ui` has `base.css` and `motion.css`, and `@lervo/design-tokens` has the generated `tokens.css`.
- **Exports.** Each `package.json` `exports` map is the whole public surface. It lists the barrel as `.` and each global stylesheet by name. `@lervo/design-tokens` also exports `./tokens.json` for checks and for a site build that reads resolved values.

### Imports

- **Consumers** import each package by its root, such as `import { Button } from "@lervo/ui"`, or by a stylesheet its `exports` map lists. A path into a package, such as `@lervo/ui/src/Button/Button` or a relative path into `packages/`, is a deep import.
- **Inside a package**, a module imports another folder through that folder's `index.ts`, such as `../Mark`, never `../Mark/Mark`. It imports its own folder's files directly. A CSS module is imported only by a file in its own folder.
- **Layer rules.** In `eslint.config.js`, the packages take the place `ui/` and `design/` hold in `adeLayerRules`. They import no ADE module and no Lervo package other than `@lervo/design-tokens`. The ADE's `adeLervoImports` group allows `@lervo/ui` and `@lervo/design-tokens` beside `@lervo/session-host-contract`.

### Lint enforces the shape

ESLint, in the pre-push check and the Code quality run, fails on:

- a deep import into either package, from any workspace;
- a source file directly in a package's `src/`, other than the barrel;
- a file in a component folder whose name is neither the folder's name nor `index.ts`, other than the component's own CSS module and tests;
- an import of another folder's file instead of its `index.ts`, or of a CSS module from outside its folder.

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
- Each change to `packages/ui/`, the token file, or a screen's layout reruns the accessibility pass locally and compares the catalog with `main` in headless WebKit. The pull request records both. CI does not run them, for the reason ADR-0616 gives.
- If a regression the local pass should have caught reaches `main`, these checks join the ADE workflow, filtered to both packages and the catalog.

## Consequences

- A component's files sit together, and its public surface is one `index.ts`.
- Features and the catalog see the design system only through two package roots, and lint rejects any other path. The site and the documentation get the same surface when they start.
- The move rewrites every import of `src/ui/` and `src/design/` in the ADE, which is about 60 source files, 30 script and test files, and the catalog. It lands as one change with no change in behavior. Work that edits `src/ui/` at the same time waits for it or rebases onto it. That includes the status line redesign (pli_0f0a1271).
- Source exports tie consumers to a bundler that compiles TypeScript and CSS modules. A consumer without one needs a build step first.
- The ADE's release completion and workflows must treat both packages as ADE paths. Otherwise a design change could ship without an ADE release intent or skip the ADE checks.

## Verification

- Before the move, the convention document exists and the ADE convention links it.
- After the move:
  - `pnpm --filter @lervo/ade check` passes, with the literal-value, motion, catalog, and generated-output checks reading from the packages;
  - `apps/ade/src/ui/` and `apps/ade/src/design/` no longer exist.
- ESLint rejects a deep import, a flat file in `src/`, and an import past a folder's `index.ts`. Each rule has a test that shows it fail on such a file.
- The ADE's layout and motion checks pass, and the catalog comparison with `main` shows no change.
- Real-app shots in light and dark, taken before and after the move, match.
