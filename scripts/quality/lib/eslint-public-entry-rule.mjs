import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import ts from "typescript";

import { REPOSITORY_ROOT } from "./eslint-design-system-rule.mjs";

const SOURCE = join("apps", "ade", "src");
const INDEX = "index.ts";
/** The ports, which one index gives out. */
const PORTS = "ports";
/** The features, each with an index of its own. */
const FEATURES = "features";
/** The folder of a feature whose own index is its model entry. */
const MODEL = "model";

const readFile = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);

/** The names an index gives out, as the modules it takes them from call them. */
function offered(index, read) {
  const text = read(index);
  if (text === null) return new Set();
  const { statements } = ts.createSourceFile(index, text, ts.ScriptTarget.Latest);
  return new Set(
    statements.filter(ts.isExportDeclaration).flatMap(({ exportClause, moduleSpecifier }) => {
      if (exportClause === undefined)
        return [...offered(join(dirname(index), moduleSpecifier.text, INDEX), read)];
      return ts.isNamedExports(exportClause)
        ? exportClause.elements.map(({ propertyName, name }) => (propertyName ?? name).text)
        : [];
    }),
  );
}

/** The entries of the owner a module lies in, the narrowest first; none when it is no inner module. */
function entriesAbove(source, path) {
  const [layer, feature, part] = relative(source, path).split(sep);
  if (layer === PORTS) return feature === undefined ? [] : [join(source, layer)];
  if (layer !== FEATURES || part === undefined) return [];
  const owner = join(source, layer, feature);
  return part === MODEL ? [join(owner, MODEL), owner] : [owner];
}

/**
 * A test reads the inside of the module it tests, but takes what the owner gives out from its
 * index, as the app does: the inner path adds a second way in that breaks when the module moves.
 */
export function publicEntryRule(root = REPOSITORY_ROOT, read = readFile) {
  return {
    meta: {
      type: "problem",
      docs: { description: "Take what an index gives out from that index." },
      messages: {
        throughEntry:
          '{{names}}: {{entry}} gives this out; import it from there (ADE convention, "Features in the UI").',
      },
      schema: [],
    },
    create(context) {
      const source = join(root, SOURCE);
      return {
        ImportDeclaration(node) {
          const specifier = node.source.value;
          if (!specifier.startsWith(".")) return;
          const target = resolve(dirname(context.filename), specifier);
          const taken = node.specifiers
            .filter(({ type }) => type === "ImportSpecifier")
            .map(({ imported }) => imported.name);
          for (const entry of entriesAbove(source, target)) {
            if (entry === target) return;
            const names = offered(join(entry, INDEX), read);
            const given = taken.filter((name) => names.has(name));
            if (given.length === 0) continue;
            context.report({
              node: node.source,
              messageId: "throughEntry",
              data: { names: given.join(", "), entry: relative(root, entry) },
            });
            return;
          }
        },
      };
    },
  };
}

export const publicEntryPlugin = {
  meta: { name: "lervo-public-entry" },
  rules: { "through-entry": publicEntryRule() },
};
