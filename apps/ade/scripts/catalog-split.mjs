// Decides which compiled catalog holds each message, from the interface's own imports (ADE
// performance, "Size"). The start catalog holds what the modules imported statically from the entry
// name. A module loaded with `withMessages("<view>", () => import(...))` gets the catalog `<view>`,
// which holds what that module's static imports name beyond the start catalog.
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";

import ts from "typescript";

/** The catalog the start screen loads with the interface. */
export const START_CATALOG = "start";

const SOURCE = /\.tsx?$/u;

/** The source file a relative import names, or null for a stylesheet or another asset. */
function importedSource(from, specifier) {
  const base = resolve(dirname(from), specifier);
  const candidates = SOURCE.test(base)
    ? [base]
    : [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found !== undefined) return found;
  // An import this cannot follow would hide the messages behind it, so it stops the split.
  if (extname(specifier) === "") throw new Error(`${from} imports ${specifier}, which is no file.`);
  return null;
}

const isImportCall = (node) =>
  ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;

const isWithMessages = (node) =>
  ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === "withMessages";

/**
 * What one module contributes: the modules it imports statically, the ones it loads on first use
 * with the catalog each is loaded with, and every string it holds, which names the messages it
 * uses. Type-only imports load nothing, so they are left out.
 */
function readModule(file) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const imports = [];
  const lazy = [];
  const strings = new Set();
  const relative = (specifier) =>
    ts.isStringLiteralLike(specifier) && specifier.text.startsWith(".")
      ? importedSource(file, specifier.text)
      : null;
  const visit = (node, catalog) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const typeOnly = ts.isImportDeclaration(node)
        ? node.importClause?.isTypeOnly === true
        : node.isTypeOnly;
      const imported = node.moduleSpecifier === undefined ? null : relative(node.moduleSpecifier);
      if (!typeOnly && imported !== null) imports.push(imported);
      return;
    }
    if (isImportCall(node)) {
      const [specifier] = node.arguments;
      const imported = specifier === undefined ? null : relative(specifier);
      if (imported !== null) lazy.push({ file: imported, catalog });
      return;
    }
    if (ts.isStringLiteralLike(node)) strings.add(node.text);
    const [name] = isWithMessages(node) ? node.arguments : [];
    const within = name !== undefined && ts.isStringLiteralLike(name) ? name.text : catalog;
    ts.forEachChild(node, (child) => visit(child, within));
  };
  visit(source, null);
  return { imports, lazy, strings };
}

/**
 * Splits `messageIds` over the catalogs of the interface whose entry module is `entry`.
 *
 * `catalogs` maps each catalog to its message IDs, the start catalog first. `uncovered` lists what
 * no catalog can hold: a message that a lazily loaded module uses without a catalog of its own, as
 * `{ id, module }`, and a message that no loaded module uses, with a null module.
 */
export function splitMessages(entry, messageIds) {
  const known = new Set(messageIds);
  const modules = new Map();
  const moduleAt = (file) => {
    if (!modules.has(file)) modules.set(file, readModule(file));
    return modules.get(file);
  };
  // Everything that loads with `from`: its static imports, and what they load on first use.
  const reach = (from) => {
    const files = new Set();
    const lazy = [];
    const pending = [from];
    for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
      if (files.has(file)) continue;
      files.add(file);
      const module = moduleAt(file);
      pending.push(...module.imports);
      lazy.push(...module.lazy);
    }
    const ids = new Set();
    for (const file of files)
      for (const text of moduleAt(file).strings) if (known.has(text)) ids.add(text);
    return { ids, lazy };
  };

  const start = reach(entry);
  const catalogs = new Map([[START_CATALOG, start.ids]]);
  const uncovered = [];
  const visited = new Set();
  const pending = [...start.lazy];
  for (let load = pending.pop(); load !== undefined; load = pending.pop()) {
    const key = `${load.catalog ?? ""}\n${load.file}`;
    if (visited.has(key)) continue;
    visited.add(key);
    const reached = reach(load.file);
    pending.push(...reached.lazy);
    const own = [...reached.ids].filter((id) => !start.ids.has(id));
    if (load.catalog === null) {
      uncovered.push(...own.map((id) => ({ id, module: load.file })));
      continue;
    }
    if (load.catalog === START_CATALOG)
      throw new Error(`${load.file} loads on first use, so its catalog cannot be the start one.`);
    const catalog = catalogs.get(load.catalog) ?? new Set();
    for (const id of own) catalog.add(id);
    catalogs.set(load.catalog, catalog);
  }
  const held = new Set([...catalogs.values()].flatMap((ids) => [...ids]));
  const missing = new Set(uncovered.map(({ id }) => id));
  for (const id of messageIds)
    if (!held.has(id) && !missing.has(id)) uncovered.push({ id, module: null });
  return {
    catalogs: Object.fromEntries(
      [...catalogs].map(([name, ids]) => [name, messageIds.filter((id) => ids.has(id))]),
    ),
    uncovered,
  };
}
