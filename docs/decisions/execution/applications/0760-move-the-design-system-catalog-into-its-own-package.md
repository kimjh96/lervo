# ADR-0760: Move the design system catalog into its own package

Status: `accepted`
Decision date: 2026-12-07
Amends: [ADR-0742](0742-move-the-ade-design-system-into-design-tokens-and-ui-packages.md) (the catalog stays in `apps/ade/catalog/`)
Amended by: [ADR-0800](../../operations/services/continuous-integration/0800-verify-the-ade-inside-the-required-check.md) (the catalog's check and accessibility pass run in Code quality, not on the `paths` filter of `ade.yml`)
Related: [ADR-0615](../../release/packaging/0615-version-the-ade-apart-from-the-cli.md)

## Context

ADR-0742 moved the tokens into `@lervo/design-tokens` and the shared components into `@lervo/ui`, and kept the catalog in `apps/ade/catalog/`. Its reason was that the catalog rendered with the ADE's window material and fonts, and that its accessibility and coverage checks ran against the ADE's build.

After that move, the catalog no longer needs anything of the ADE:

- It imports React, React DOM, `@lervo/ui`, its stylesheets `base.css` and `motion.css`, and its own files. The material and the fonts come from `@lervo/ui/base.css`, not from the ADE.
- Its build had its own Vite configuration, `apps/ade/vite.catalog.config.ts`, and its own HTML entry. It shared only the folder and the `package.json` with the app.

The introduction site will show the catalog's entries as live examples (ADR-0742, "Use by the site and documentation"). Under ADR-0742 it would have to import them from `apps/ade`, an application, so the site would depend on the ADE. The product owner asked for the catalog to become a package that depends on the two design system packages only, with the checks that read it (pli_c3df1512).

## Decision

### One private package for the catalog

- **`@lervo/catalog`** in `packages/catalog/` holds:
  - the catalog page in `src/` and its HTML entry, `index.html`;
  - its Vite configuration, `vite.config.ts`, which serves it on port 1421;
  - the coverage test, `test/catalog-components.test.ts`;
  - the accessibility pass, `scripts/check-accessibility.mjs`, with its contrast measure;
  - the catalog comparison, `scripts/compare-catalog.mjs`, which is new;
  - `scripts/catalog-page.mjs`, which the two WebKit checks share: it builds the catalog, serves the build, starts WebKit, and opens the page in one mode.
- **Its surface.** The `exports` map lists only `.`, the barrel `src/index.ts`. The barrel exports `entries` and the types `Entry` and `Variant`, which is what the site's live examples need. The page, the demos, and the foundations are not exported.
- **Dependencies.** It depends on `@lervo/ui`, `@lervo/design-tokens`, React, and React DOM. It imports no other Lervo package, and no package imports it except the site.
- **Source, not a build.** Like the other two packages, it exports TypeScript and CSS source and has no `dist/` build.

### The ADE does not import the catalog

- `adeLervoImports` in `eslint.config.js` already allows the ADE only `@lervo/session-host-contract`, `@lervo/ui`, and `@lervo/design-tokens`, so an import of `@lervo/catalog` from the ADE fails ESLint.
- `scripts/quality/check-package-boundaries.mjs` already allows the ADE only those three workspace dependencies. It now also lists the catalog's: `@lervo/ui` and `@lervo/design-tokens`.
- The ADE drops its `catalog` and `test:accessibility` scripts and its `axe-core` dependency.

### Checks hold the boundary

- **Layer rule.** The catalog's layer in `eslint.config.js` covers `packages/catalog/src/`. It imports no file outside that folder and no `@lervo/*` package other than `@lervo/ui` and `@lervo/design-tokens`.
- **Deep imports.** The deep-import rule lists `@lervo/catalog` beside the other two packages, so a path into the package, such as `@lervo/catalog/src/entries`, fails.
- **Stylesheet and HTML paths.** `check-design-paths` reads `packages/catalog/` beside `apps/ade/` and the other two packages.
- **Design values.** The literal-value check reads `packages/catalog/src/`. It fails when that folder is gone, as it fails for every folder it reads.
- **The ADE's interface rules.** The ADE's interface rules and the catalog rule apply to the catalog's source in its new place.

### The checks that read the catalog move with it

- **Coverage.** The coverage test runs with the package's `check` script, `pnpm --filter @lervo/catalog run check`, which also type-checks the package. The ADE workflow's check job runs it after `pnpm ade:check`.
- **Accessibility.** The pass runs with `pnpm --filter @lervo/catalog run test:accessibility`. The ADE workflow's layout job runs it, as ADR-0742 decided.
- **Comparison.** ADR-0742 required comparing the catalog with `main` in headless WebKit, and no script did it. `pnpm --filter @lervo/catalog compare` does it now:
  - It builds this tree's catalog. For the base, it builds the catalog of `--base <ref>` (`origin/main` by default), or it reads a catalog built before with `--base-build <directory>`.
  - It builds a revision's catalog from that revision's own `packages/catalog`, `packages/ui`, and `packages/design-tokens`, which it extracts with `git archive`. An alias for each entry of those packages' `exports` maps points the build at them.
  - It takes a screenshot of every section in light and dark with animations disabled. A section is one of the catalog's own, known by its id; a section that a component draws inside one is part of that shot. A section that differs by one byte, or that the base shows and this tree does not, fails the run, and both shots are written for review. A section only this tree shows is listed as new.
  - It fails when it took no shot at all, so a page that does not draw never passes.
  - It stays local, as ADR-0742 decided: no regression it would have caught has reached `main`.
- A revision before this decision has no `packages/catalog`. For such a revision, the comparison says so and asks for `--base-build`.

### Versioning and review

The catalog's changes are ADE changes, as `@lervo/ui`'s are under ADR-0742:

- The `paths` filters of `.github/workflows/ade.yml` and `ade-review.yml` list `packages/catalog/**` in place of `apps/ade/catalog/**`.
- `isInterfacePath` in `scripts/quality/lib/ade-review.mjs` matches `packages/catalog/` in place of `apps/ade/catalog/`, still without tests.
- A catalog change carries an ADE release intent.

## Consequences

- The site imports `entries` from `@lervo/catalog` without depending on the ADE.
- The ADE's build, its check, and its dependencies no longer include the catalog, so `pnpm ade:check` no longer runs the coverage test. The ADE workflow runs the catalog's `check` in the same job instead.
- The catalog comparison is a script with a test, not a manual step. A pull request records its output line.
- A comparison against a revision before this decision needs a catalog built from that revision first.
- The pull request template, the pull-request contract, the ADE review checklist, the release pull request body, the design system specification and plan, and the design system package convention name the new path in the same pull request.

## Verification

- `git grep -n "apps/ade/catalog"` finds the old path only in accepted decision records.
- `pnpm --filter @lervo/catalog run check` passes: the type check, the coverage test, and the comparison's tests.
- `pnpm --filter @lervo/catalog run test:accessibility` reports no finding.
- `pnpm --filter @lervo/catalog compare --base-build <catalog built before the move>` reports every section, in light and dark, unchanged, with none gone and none new.
- With a design value changed on purpose, `pnpm --filter @lervo/catalog compare --base HEAD` fails and names the changed sections. With the change undone, it passes.
- `node scripts/quality/check-package-boundaries.mjs` passes, and ESLint rejects an import of `@lervo/catalog` from `apps/ade/src/`.
