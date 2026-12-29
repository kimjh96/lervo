import { readFile } from "node:fs/promises";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

import ts from "typescript";

/** The folders of the repository that hold workspace packages. */
const WORKSPACE_FOLDERS = Object.freeze(["apps", "packages"]);

/**
 * Points each name a module imports from a workspace package at the module that declares it
 * (ADR-1102). A package's index re-exports everything the package has, and esbuild decides what a
 * split file holds from which modules an entry reaches, so one name imported through an index would
 * put the whole package in the command's start. The names and their values stay the same; an index
 * module is only no longer passed through.
 *
 * An import this cannot follow (a namespace, a default, a name no module here declares) is left as
 * it was written: it still works, and loads its package whole.
 */
export function declaringModuleImportsPlugin(repositoryRoot) {
  const entries = workspacePackageEntries(repositoryRoot);
  const declarations = declaringModules(entries);
  const owned = WORKSPACE_FOLDERS.map((name) => `${resolve(repositoryRoot, name)}${sep}`);
  return {
    name: "declaring-module-imports",
    setup(builder) {
      builder.onLoad({ filter: /\.(?:js|ts)$/ }, async ({ path }) => {
        if (
          path.includes(`${sep}node_modules${sep}`) ||
          !owned.some((root) => path.startsWith(root))
        )
          return;
        const text = await readFile(path, "utf8");
        const contents = importFromDeclaringModules(path, text, entries, declarations);
        if (contents === text) return;
        return { contents, loader: path.endsWith(".ts") ? "ts" : "js", resolveDir: dirname(path) };
      });
    },
  };
}

/** Each workspace package's built entry files, by the specifier that imports them. */
function workspacePackageEntries(repositoryRoot) {
  const entries = new Map();
  for (const group of WORKSPACE_FOLDERS)
    for (const name of readdirSync(resolve(repositoryRoot, group))) {
      const directory = resolve(repositoryRoot, group, name);
      const manifestPath = resolve(directory, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
        const file = typeof target === "string" ? target : (target?.import ?? target?.default);
        if (typeof file !== "string" || !subpath.startsWith(".") || !file.endsWith(".js")) continue;
        entries.set(`${manifest.name}${subpath.slice(1)}`, resolve(directory, file));
      }
    }
  return entries;
}

function parse(path, text) {
  const kind = path.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  return ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, false, kind);
}

/** The text with each named import of a workspace package split by declaring module. */
function importFromDeclaringModules(path, text, entries, declarations) {
  if (![...entries.keys()].some((specifier) => text.includes(`"${specifier}"`))) return text;
  const source = parse(path, text);
  let rewritten = "";
  let copied = 0;
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const entry = entries.get(statement.moduleSpecifier.text);
    const clause = statement.importClause;
    if (entry === undefined || clause === undefined || clause.isTypeOnly || clause.name) continue;
    if (!clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
    const values = clause.namedBindings.elements.filter((element) => !element.isTypeOnly);
    const found = values.map((element) =>
      declarations.find(entry, (element.propertyName ?? element.name).text),
    );
    if (found.includes(null)) continue;
    // One line, so a later line keeps its number in an error's stack.
    const imports = values.map(
      (element, index) =>
        `import { ${found[index].name} as ${element.name.text} } from ${JSON.stringify(found[index].file)};`,
    );
    rewritten += text.slice(copied, statement.getStart(source)) + imports.join(" ");
    copied = statement.end;
  }
  return rewritten + text.slice(copied);
}

/** Finds the module that declares a name an entry exports, following every re-export. */
function declaringModules(entries) {
  const modules = new Map();
  const target = (from, specifier) =>
    specifier.startsWith(".")
      ? resolve(dirname(from), specifier)
      : (entries.get(specifier) ?? null);
  const read = (file) => {
    if (!modules.has(file)) modules.set(file, readExports(file));
    return modules.get(file);
  };
  const find = (file, name, visited) => {
    const visit = `${file}\0${name}`;
    if (visited.has(visit)) return null;
    visited.add(visit);
    const module = read(file);
    if (module.declared.has(name)) return { file, name };
    const named = module.named.get(name) ?? null;
    if (named !== null) {
      // `import { a } from "./a.js"; export { a };` re-exports as `export { a } from` does.
      const source = named.from === null ? (module.imported.get(named.name) ?? null) : named;
      const next = source === null ? null : target(file, source.from);
      return next === null ? { file, name } : find(next, source.name, visited);
    }
    for (const specifier of module.stars) {
      const next = target(file, specifier);
      const found = next === null ? null : find(next, name, visited);
      if (found !== null) return found;
    }
    return null;
  };
  return { find: (file, name) => find(file, name, new Set()) };
}

/** What one built module declares, re-exports by name, re-exports whole, and imports by name. */
function readExports(file) {
  const module = { declared: new Set(), named: new Map(), stars: [], imported: new Map() };
  for (const statement of parse(file, readFileSync(file, "utf8")).statements) {
    if (ts.isImportDeclaration(statement)) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          module.imported.set(element.name.text, {
            from: statement.moduleSpecifier.text,
            name: (element.propertyName ?? element.name).text,
          });
    } else if (ts.isExportDeclaration(statement)) {
      const from = statement.moduleSpecifier?.text ?? null;
      if (statement.exportClause === undefined) module.stars.push(from);
      else if (ts.isNamedExports(statement.exportClause))
        for (const element of statement.exportClause.elements)
          module.named.set(element.name.text, {
            from,
            name: (element.propertyName ?? element.name).text,
          });
      else module.declared.add(statement.exportClause.name.text);
    } else if (statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) {
      // `export default function name() {}` exports `default`; its own name stays in the module.
      const isDefault = statement.modifiers.some(
        ({ kind }) => kind === ts.SyntaxKind.DefaultKeyword,
      );
      if (statement.name !== undefined && !isDefault) module.declared.add(statement.name.text);
      for (const { name } of statement.declarationList?.declarations ?? [])
        for (const bound of boundNames(name)) module.declared.add(bound);
    }
  }
  return module;
}

/** Every name a declaration binds, through any depth of `{ a, b: [c] }`. */
function boundNames(name) {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : boundNames(element.name),
  );
}
