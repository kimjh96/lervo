// What the component checks read from a component's source: the opening tags of its controls and
// the stylesheet modules it styles them with.
import { dirname, resolve } from "node:path";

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

/**
 * The stylesheet modules a component imports, by the name it reads them with, including one
 * another module passes on, such as `sheetStyles` from `ui/Sheet`. `sourceOf` reads a module's
 * source by its path without an extension.
 */
export function stylesheetsOf(source, file, sourceOf = () => undefined) {
  const found = new Map(
    [...source.matchAll(/import (\w+) from "(\.[^"]+\.module\.css)"/gu)].map(([, name, path]) => [
      name,
      resolve(dirname(file), path),
    ]),
  );
  for (const [, names, path] of source.matchAll(/import \{([^}]*)\} from "(\.[^"]+)"/gu)) {
    const module = resolve(dirname(file), path);
    const passed = sourceOf(module);
    if (passed === undefined) continue;
    const own = stylesheetsOf(passed, module);
    for (const [, inner, outer] of passed.matchAll(/export \{\s*(\w+) as (\w+)\s*\}/gu))
      for (const imported of names.split(","))
        if (imported.trim() === outer && own.has(inner)) found.set(outer, own.get(inner));
  }
  return found;
}

/** The rules of a stylesheet, without comments, as `{ selector, body }`. */
export function rulesOf(css) {
  return [...css.replace(/\/\*[\s\S]*?\*\//gu, "").matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)].map(
    ([, selector, body]) => ({ selector: selector.trim().replaceAll(/\s+/gu, " "), body }),
  );
}
