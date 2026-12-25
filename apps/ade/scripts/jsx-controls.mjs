// What the component checks read from a component's source: the opening tags of its controls and
// the stylesheet modules it styles them with.
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { interfaceFiles, REPOSITORY_ROOT, UI_SOURCE } from "./interface-sources.mjs";

/**
 * The opening tags of the elements a pattern names, as `[tag, attributes]`, with braces and quotes
 * balanced, so a prop's arrow body never ends a tag early.
 */
export function* openingTags(source, names) {
  for (const start of source.matchAll(new RegExp(`<(${names})\\b`, "gu"))) {
    let depth = 0;
    let quote = null;
    for (let index = start.index + start[0].length; index < source.length; index += 1) {
      const character = source[index];
      if (quote !== null) {
        if (character === quote) quote = null;
      } else if (character === '"' || character === "'" || character === "`") quote = character;
      else if (character === "{") depth += 1;
      else if (character === "}") depth -= 1;
      else if (character === ">" && depth === 0) {
        yield [start[1], source.slice(start.index + start[0].length, index)];
        break;
      }
    }
  }
}

/** The opening tags of the controls in a component, as `[tag, attributes]`. */
export const controls = (source) => openingTags(source, "button|select|input|textarea");

/** The workspace packages a component may import a stylesheet through, by their barrels. */
export const PACKAGES = new Map([["@lervo/ui", join(REPOSITORY_ROOT, UI_SOURCE, "index")]]);

/** The stylesheet modules a module imports itself, by the name it reads them with. */
const ownStylesheets = (source, file) =>
  new Map(
    [...source.matchAll(/import (\w+) from "(\.[^"]+\.module\.css)"/gu)].map(([, name, path]) => [
      name,
      resolve(dirname(file), path),
    ]),
  );

/** A specifier's names as `[imported, local]`, without type-only names: `a, b as c`. */
const namesOf = (list) =>
  list
    .split(",")
    .map((name) => name.trim().split(/\s+as\s+/u))
    .filter(([name]) => name !== "" && !name.startsWith("type "))
    .map(([imported, local]) => [imported, local ?? imported]);

/**
 * The module a specifier names from `file`: a relative path, or a workspace package by its
 * barrel, as a path without an extension; `undefined` for any other package.
 */
const moduleOf = (specifier, file, packages) =>
  specifier.startsWith(".") ? resolve(dirname(file), specifier) : packages.get(specifier);

/**
 * The source of a module by its path without an extension, or of its folder's `index`, as
 * `{ path, source }`.
 */
function sourceAt(module, sourceOf) {
  for (const path of [module, join(module, "index")]) {
    const source = sourceOf(path);
    if (source !== undefined) return { path, source };
  }
  return undefined;
}

/**
 * The stylesheet a module exports as `name`: its own, passed on as `export { styles as name }` or
 * `export { default as name } from "./x.module.css"`, or one a module it re-exports from passes on, through `export { name } from` or `export *`.
 */
function exportedStylesheet(module, name, sourceOf, seen = new Set()) {
  const found = sourceAt(module, sourceOf);
  if (found === undefined || seen.has(found.path)) return undefined;
  seen.add(found.path);
  const { path, source } = found;
  const own = ownStylesheets(source, path);
  for (const [, list] of source.matchAll(/export \{([^}]*)\}(?!\s*from)/gu))
    for (const [inner, outer] of namesOf(list))
      if (outer === name && own.has(inner)) return own.get(inner);
  for (const [, list, specifier] of source.matchAll(/export \{([^}]*)\} from "(\.[^"]+)"/gu))
    for (const [inner, outer] of namesOf(list))
      if (outer === name)
        return inner === "default" && specifier.endsWith(".module.css")
          ? resolve(dirname(path), specifier)
          : exportedStylesheet(resolve(dirname(path), specifier), inner, sourceOf, seen);
  for (const [, specifier] of source.matchAll(/export \* from "(\.[^"]+)"/gu)) {
    const passed = exportedStylesheet(resolve(dirname(path), specifier), name, sourceOf, seen);
    if (passed !== undefined) return passed;
  }
  return undefined;
}

/**
 * The stylesheet modules a component imports, by the name it reads them with, including one
 * another module passes on, such as `sheetStyles` from `@lervo/ui`, through any barrel between
 * them. `sourceOf` reads a module's source by its path without an extension.
 */
export function stylesheetsOf(source, file, sourceOf = () => undefined, packages = PACKAGES) {
  const found = ownStylesheets(source, file);
  for (const [, list, specifier] of source.matchAll(/import \{([^}]*)\} from "([^"]+)"/gu)) {
    const module = moduleOf(specifier, file, packages);
    if (module === undefined) continue;
    for (const [imported, local] of namesOf(list)) {
      const passed = exportedStylesheet(module, imported, sourceOf);
      if (passed !== undefined) found.set(local, passed);
    }
  }
  return found;
}

/**
 * The interface's modules under `root` by path, components and scripts both, and `sourceOf`, which
 * reads one by its path without an extension, as `stylesheetsOf` asks.
 */
export async function interfaceModules(root) {
  const sources = new Map();
  for await (const path of interfaceFiles(root, /\.tsx?$/u))
    sources.set(path, await readFile(path, "utf8"));
  const sourceOf = (module) => sources.get(`${module}.tsx`) ?? sources.get(`${module}.ts`);
  return { sources, sourceOf };
}

/** The rules of a stylesheet, without comments, as `{ selector, body }`. */
export function rulesOf(css) {
  return [...css.replace(/\/\*[\s\S]*?\*\//gu, "").matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)].map(
    ([, selector, body]) => ({ selector: selector.trim().replaceAll(/\s+/gu, " "), body }),
  );
}
