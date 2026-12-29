# Lervo design system packages

Status: `active`
As of: 2026-12-07

This part of the [Lervo ADE convention](../ade-convention.md) records how the design system is laid out, imported, owned, and extended once it lives in two workspace packages, as [ADR-0742](../../decisions/execution/applications/0742-move-the-ade-design-system-into-design-tokens-and-ui-packages.md) decides. The [design system specification](../../specifications/execution/product-surfaces/ade-design-system.md) stays canonical for what each value and component means, and the token file stays canonical for values.

## The two packages

| Package                | Folder                    | Holds                                                                                                                   | Depends on                               |
| ---------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `@lervo/design-tokens` | `packages/design-tokens/` | `tokens.json`, its generators, the committed outputs (`tokens.css`, `motion.ts`, `sizes.ts`), and the stale-output test | nothing                                  |
| `@lervo/ui`            | `packages/ui/`            | the shared components and their helpers                                                                                 | `@lervo/design-tokens`, React, React DOM |

- Both packages are private and never published. The ADE's version line carries their changes, so a change to either one is an ADE change: it runs the ADE checks and review, its commits take the package's own scope (`ui` or `design-tokens`), and its author adds an ADE release intent with `node scripts/release/commands/create-release-intent.mjs --target ade`.
- Both export TypeScript and CSS source. The consumer's bundler compiles them, as Vite and Vitest do for the ADE. Neither has a `dist/` build until a consumer needs compiled JavaScript.
- `@lervo/ui` knows nothing of Lervo concepts. It imports no ADE module and no Lervo package other than `@lervo/design-tokens`.

## Folders

- **One folder per component.** A component lives in a PascalCase folder of its own name, such as `packages/ui/src/Button/`, with `Button.tsx`, `Button.module.css` when it has styles, and `index.ts`. The folder holds one component, and its file declares no other, not even a private one: every other `.tsx` file in it is a test. The folder is flat, with no subfolder.
- **A part of one component**, such as the row of a menu, has its own folder too. The components that draw it import it through its `index.ts`; the package's barrel leaves it out, and the catalog shows it in the entry of the component that draws it.
- **Helpers by concern.** A helper that more than one module uses lives in a kebab-case folder named for its concern, such as `motion/`, `placement/`, `focus/`, or `scroll/`, with an `index.ts`.
- **The icon set** lives in `icons/`, the one concern folder that holds a `.tsx` file: `icons/icons.tsx` draws every icon, since each is one path in the same frame, and a new icon joins that file. Any other `.tsx` file outside a component's own folder is a component in the wrong place.
- **A helper one component uses alone** sits beside that component's `.tsx` and is not exported by its `index.ts`. `Presence/` holds `layer-motion.ts` and `place-space.ts` this way.
- **A stylesheet a helper applies** lives in the helper's concern folder and is named for the helper, such as `scroll/scroll-edges.module.css`.
- **Only the barrel and global stylesheets sit in `src/`.** `@lervo/ui` has `src/index.ts`, `base.css`, and `motion.css`; `@lervo/design-tokens` has `src/index.ts` and the generated `tokens.css`.

## Barrels and exports

- A folder's `index.ts` exports only what other modules use. Tests import the file they test directly.
- Each package's `src/index.ts` re-exports the public surface of every folder that code outside the package uses, and nothing else.
- Each `package.json` `exports` map is the package's whole public surface: the barrel as `.`, and each global stylesheet by name. `@lervo/design-tokens` also exports `./tokens.json`, which the ADE checks read and a site build may read for resolved values.
- Adding or removing an entry in a package's `exports` map is a convention change, reviewed by the Experience Designer and the ADE Engineer. Adding a new component's folder to the barrel is part of adding the component, below, and needs no separate review.

## Imports

- **From outside a package**, import it by its root, `import { Button } from "@lervo/ui"`, or a stylesheet its `exports` map lists, `import "@lervo/ui/base.css"`. Any other path into a package, such as `@lervo/ui/src/Button/Button` or a relative path into `packages/`, is a deep import, and ESLint rejects it from any workspace, in an import or in a Vitest mock such as `vi.mock`.
- **Inside a package**, a module imports another folder through its `index.ts` (`../Mark`, never `../Mark/Mark`) and its own folder's files directly. A CSS module is imported only by a file in its own folder.
- **Stylesheets.** A stylesheet outside a package reaches it only through an exported stylesheet, by the package name, such as `@import "@lervo/design-tokens/tokens.css"`. No `composes … from` names a file in another folder, inside a package or across packages: a component's classes are not its public surface, so a component that needs another's look renders it or passes a prop.
- **HTML.** `index.html` links only the ADE's own stylesheets and never a path into a package. `apps/ade/src/app/global.css` imports `@lervo/ui/base.css` first, so the tokens and the default text apply before the first paint, as the launch view needs; `src/main.tsx` imports `@lervo/ui/motion.css`. ADR-0742 named `main.tsx` for `base.css` too, but a stylesheet a script imports applies only after the script runs.
- **Layers.** In `eslint.config.js`, the packages hold the place in `adeLayerRules` that `ui/` and `design/` held: features, `app/`, and the catalog may import them; models, ports, and platform adapters do not import `@lervo/ui`; and the packages import no ADE module and no Lervo package other than `@lervo/design-tokens`, which imports none.

ESLint enforces the TypeScript side of these rules through `scripts/quality/lib/eslint-design-system-rule.mjs`: `no-deep-import` in every workspace and `package-shape` in both packages' `src/`. The lint rule `component-folder` refuses a second component in a file of `packages/ui/src/`, as in the ADE. `apps/ade/scripts/check-design-paths.mjs` enforces the stylesheet and HTML side over `apps/ade/` and both packages, reading a path with or without quotes, and its test runs with every ADE check. `scripts/quality/check-package-boundaries.mjs` keeps the packages' own dependencies to these. Each package's `typecheck` script runs with the ADE's build, since the root type check leaves them to their own `tsconfig.json`.

## Ownership

- The Experience Designer decides token values and component design, and reviews changes to them.
- The ADE Engineer maintains both packages' code, their checks, and this convention, and reviews structural changes.
- An ADE check that names a file in either package fails when the file is gone, so a later move cannot leave a check that checks nothing. A new check that names a file does the same and has a test that shows it fail.

## Use by the site and documentation

- The introduction site depends on both packages through the workspace and imports them by their roots. When it starts, `@lervo/design-tokens` adds the output the site reads, such as resolved values per mode as JSON, beside the CSS the ADE reads.
- If the site renders components, it renders those of `@lervo/ui`, and its live examples come from the `entries` that `@lervo/catalog` exports ([ADR-0760](../../decisions/execution/applications/0760-move-the-design-system-catalog-into-its-own-package.md)).
- The documentation describes components from the specification and links the catalog. It never copies a value.

## Adding a component

1. Confirm with the Experience Designer that the [design system specification](../../specifications/execution/product-surfaces/ade-design-system.md) describes it; add its entry there first if not.
2. Create `packages/ui/src/<Name>/` with `<Name>.tsx`, `<Name>.module.css` if it has styles, and `index.ts` that exports the component and any type its props need.
3. Take every design value from a token; the [specification](../../specifications/execution/product-surfaces/ade-design-system.md#rules-for-values) lists the few values allowed without one. A value the token file lacks is a token change, decided by the Experience Designer.
4. Reach other components and helpers through their folders' `index.ts`. Place a helper only it uses beside its `.tsx`.
5. Add its export to `packages/ui/src/index.ts`, unless only another component of the package draws it.
6. Add its catalog entry under `packages/catalog/src/` for each state, or name it in `parts` of the entry whose variants show it, as a sheet's fields and actions are, with each demo component in [a folder of its own](../ade-convention.md#component-folders), so the coverage test and the accessibility pass see it.
7. If an ADE check must treat it by name, as the elevation check treats a window, add its path to the check and a test that fails when the path is gone.
8. Run the touched tests, the literal-value and motion checks, the accessibility pass (`pnpm --filter @lervo/catalog test:accessibility`), and the catalog comparison with `main` (`pnpm --filter @lervo/catalog compare`), in which every existing entry is unchanged and only the new component's entries are new; record both of the last two in the pull request with an ADE release intent.
9. The Experience Designer reviews the new catalog entries in light and dark and approves the component's design before the pull request merges.
