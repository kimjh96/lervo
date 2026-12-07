// Where the ADE's interface lives since the design system moved into workspace packages
// (ADR-0742): the app's own source and the shared components. ADE checks read both from the
// repository root, so each file they name or report reads the same wherever it lives.
import { access, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

/** The repository's root, which every path an ADE check names or reports is relative to. */
export const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");

/** The ADE's own source. */
export const APP_SOURCE = "apps/ade/src/";

/** The shared components, `@lervo/ui`. */
export const UI_SOURCE = "packages/ui/src/";

/** The directories of the interface's source, each of which an ADE check reads. */
export const INTERFACE_SOURCES = [APP_SOURCE, UI_SOURCE];

/** The design system catalog, `@lervo/catalog`, which the design value check also reads. */
export const CATALOG = "packages/catalog/src/";

/**
 * The files under `directory` whose name `extension` matches, depth first. Generated message
 * catalogs (`i18n/generated/`) are no one's source and are left out.
 */
export async function* filesUnder(directory, extension) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "generated") yield* filesUnder(path, extension);
    } else if (extension.test(entry.name)) yield path;
  }
}

/** The failure of a source directory a check reads that is gone. */
export const missingSource = (directory) =>
  `${directory}: read by the ADE checks but missing; move INTERFACE_SOURCES with it`;

/**
 * The files of the interface's source under `root` whose name `extension` matches. A directory
 * that is gone rejects, so a check never passes by reading nothing, as when the design system
 * moves (ADR-0742).
 */
export async function* interfaceFiles(root, extension, directories = INTERFACE_SOURCES) {
  for (const directory of directories) {
    const path = join(root, directory);
    try {
      await access(path);
    } catch (error) {
      throw new Error(missingSource(directory), { cause: error });
    }
    yield* filesUnder(path, extension);
  }
}
