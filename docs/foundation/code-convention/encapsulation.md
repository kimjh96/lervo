# Encapsulation and public surfaces

Status: `active`
As of: 2026-12-27

This part of the [code convention](../code-convention.md) decides what a module, feature, or package exposes and what its callers may reach. A surface is a promise: everything exported can be depended on, so it changes only with its callers, migration, documentation, and verification in scope.

- Expose the smallest stable surface consumers need. Keep implementations, private types, constants, and focused tests beside their owner.
- Import through a package's public contract, never another package's internal path.
- Facades and barrels re-export; they hold no business logic and create no cycles.
- Keep shared types with the contract that defines them, not in global type or constant collections.

## E1. Reach another feature or package only through its narrowest entry

A caller imports the entry that holds what it needs and nothing more. When an entry would carry more than the caller's layer may load, the owner adds a narrower entry; the caller never reaches past it into internal modules.

- **Wrong:** in the ADE, a feature's `index.ts` exported its views beside its model, so a model that imported another feature's index loaded views: agents' marks loaded the project switcher, and start's model loaded the lazy conversation (convention audit, ADE finding 5).
- **Right:** `a69056b9d` gives each feature a model entry, `model/index.ts`, which twelve model modules import instead, and the ADE layer lint refuses a model's import of another feature's index or deep model module.

## E2. Use the owner's component instead of rebuilding its internals

When a shared component owns a behavior or material, a feature composes that component. It does not copy the component's internals, so a fix in the owner reaches every use.

- **Wrong:** two surface audits found features drawing their own floating material: mention popovers, origin markers, and the working line's lists (21 breaches, `pli_0656df55`), then three more popovers and two lists, two of them opaque (`pli_e4f080ee`).
- **Right:** `6915470a4` makes them compose `ui/Popover`, and `078708eda` makes `check-surfaces.mjs` reject floating material, a fixed position, or a portal outside `src/ui`.

## E3. Do not widen a surface for tests

A test of a module lives in the `test` folder of the package that owns it and reads the module there. A test in another package uses the public entry. A symbol is not exported from a package entry because only a test needs it.

- **Wrong:** a placement mark was read by tests through the runtime package index, which kept it on the reviewed public surface although no consumer used it.
- **Wrong:** `026fc1142` took the mark off the index, but the CLI test then imported the runtime's source file, so a move inside the runtime broke another package's test.
- **Right:** `61df70828` moves the tests of the knowledge store view into the runtime's `test` folder. The tests left in the CLI use the runtime's entry, and the index stays as reviewed.
