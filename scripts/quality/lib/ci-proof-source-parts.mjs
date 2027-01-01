import { createRequire } from "node:module";

import ts from "typescript";

/**
 * Splits one source file into the parts a proof compares (ADR-1183, decision 1): the text of each
 * named function, and the code the module runs when it loads. Everything that has no name of its
 * own belongs to the nearest named function around it, or to the load code, because whatever made
 * an unnamed function ran first. A named function inside another leaves only its name there.
 *
 * V8 names the functions a test ran, so the names here must be V8's. The text is therefore the
 * output of the esbuild that Vitest runs, which renames a function that hides an outer one.
 */
const viteRequire = createRequire(
  createRequire(createRequire(import.meta.url).resolve("vitest/node")).resolve("vite"),
);

/** V8 puts a getter's or setter's keyword in front of its name. */
const ACCESSOR_PREFIX = /^(?:get|set) /u;
/** V8's names for the field initializers of a class, whose text stays in the class around them. */
const CLASS_PART = /^<\w+>$/u;
const CODE = /\.[cm]?[jt]sx?$/u;

/** Whether the file is code whose functions can be told apart. */
export const hasSourceParts = (path) => CODE.test(path) && !path.endsWith(".d.ts");

/** The name to look a V8 function name up by, or null when it names no function of its own. */
export const sourcePartName = (name) =>
  name === "" || CLASS_PART.test(name) ? null : name.replace(ACCESSOR_PREFIX, "");

const isFunction = (node) =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isConstructorDeclaration(node) ||
  ts.isGetAccessor(node) ||
  ts.isSetAccessor(node);

const plainName = (name) =>
  name !== undefined &&
  (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name))
    ? name.text
    : null;

/** What gives an unnamed function or class its name: the one thing it is the value of. */
function assignedName(node) {
  const { parent } = node;
  const named =
    ts.isVariableDeclaration(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isPropertyDeclaration(parent);
  return named && parent.initializer === node ? plainName(parent.name) : null;
}

/** The name V8 gives a function, or null where it gives none or this cannot tell. */
function functionName(node) {
  const named = ts.isConstructorDeclaration(node) ? node.parent : node;
  return named.name === undefined ? assignedName(named) : plainName(named.name);
}

/** Constructors whose objects nothing else can see until the module hands them out. */
const PLAIN_CONSTRUCTORS = new Set(["Map", "RegExp", "Set", "WeakMap", "WeakSet"]);
const isFreeze = (node) =>
  ts.isPropertyAccessExpression(node) && node.getText() === "Object.freeze";

const changesSomething = (node) =>
  ts.isAwaitExpression(node) ||
  ts.isTaggedTemplateExpression(node) ||
  ts.isDeleteExpression(node) ||
  ts.isPostfixUnaryExpression(node) ||
  (ts.isPrefixUnaryExpression(node) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken)) ||
  (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind));

/** Whether evaluating the expression only makes a value, so that loading it does nothing else. */
function onlyMakesValue(node) {
  if (isFunction(node) || isFreeze(node)) return true;
  if (changesSomething(node)) return false;
  if (ts.isCallExpression(node) && !isFreeze(node.expression)) return false;
  if (ts.isNewExpression(node) && !PLAIN_CONSTRUCTORS.has(node.expression.getText())) return false;
  // Reading a member of something that is not there yet throws.
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return false;
  let plain = true;
  ts.forEachChild(node, (child) => {
    plain &&= onlyMakesValue(child);
  });
  return plain;
}

function statementIsQuiet(statement) {
  if (
    ts.isImportDeclaration(statement) ||
    ts.isExportDeclaration(statement) ||
    ts.isFunctionDeclaration(statement) ||
    ts.isEmptyStatement(statement)
  )
    return true;
  if (ts.isVariableStatement(statement))
    return statement.declarationList.declarations.every(
      ({ name, initializer }) =>
        ts.isIdentifier(name) && (initializer === undefined || onlyMakesValue(initializer)),
    );
  // A class whose base, fields, or member names are evaluated on load can do anything there.
  return (
    ts.isClassDeclaration(statement) &&
    statement.heritageClauses === undefined &&
    statement.members.every(
      (member) =>
        isFunction(member) &&
        (member.name === undefined || !ts.isComputedPropertyName(member.name)),
    )
  );
}

/** What a name of the module itself comes from, beside `<module>#<name>` for an imported one. */
const HERE = "here";

function* boundNames(name) {
  if (ts.isIdentifier(name)) yield name.text;
  else for (const element of name.elements) if (element.name) yield* boundNames(element.name);
}

/** Where each name of the module's top level comes from. */
function topLevelNames(source) {
  const names = new Map();
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const from = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (clause?.name) names.set(clause.name.text, `${from}#default`);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) names.set(bindings.name.text, `${from}#*`);
      else
        for (const { name, propertyName } of bindings?.elements ?? [])
          names.set(name.text, `${from}#${(propertyName ?? name).text}`);
    } else if (ts.isVariableStatement(statement)) {
      for (const { name } of statement.declarationList.declarations)
        for (const bound of boundNames(name)) names.set(bound, HERE);
    } else if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
      statement.name
    )
      names.set(statement.name.text, HERE);
  }
  return names;
}

/** What the module hands out: each exported name with its origin, and the modules passed on whole. */
function exportsOf(source) {
  const exports = new Map();
  for (const statement of source.statements) {
    const exported =
      ts.canHaveModifiers(statement) &&
      ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isExportDeclaration(statement)) {
      const from = statement.moduleSpecifier?.text ?? HERE;
      const clause = statement.exportClause;
      if (clause === undefined) exports.set(`* from ${from}`, from);
      else if (ts.isNamespaceExport(clause)) exports.set(clause.name.text, `${from}#*`);
      else
        for (const { name, propertyName } of clause.elements)
          exports.set(name.text, `${from}#${(propertyName ?? name).text}`);
    } else if (exported && ts.isVariableStatement(statement)) {
      for (const { name } of statement.declarationList.declarations)
        for (const bound of boundNames(name)) exports.set(bound, HERE);
    } else if (exported) exports.set(statement.name?.text ?? "default", HERE);
  }
  return exports;
}

/** A statement that only gives functions their names, which loading it does not run. */
const isFunctionStatement = (statement) =>
  (ts.isFunctionDeclaration(statement) && statement.name !== undefined) ||
  (ts.isVariableStatement(statement) &&
    statement.declarationList.declarations.every(
      ({ name, initializer }) =>
        ts.isIdentifier(name) && initializer !== undefined && isFunction(initializer),
    ));

/** The code that ran, without types and comments. Vite hands JavaScript on without esbuild. */
function transformed(path, text) {
  if (/\.[cm]?tsx?$/u.test(path))
    return viteRequire("esbuild").transformSync(text, {
      loader: path.endsWith("x") ? "tsx" : "ts",
      target: "esnext",
      legalComments: "none",
    }).code;
  return ts.transpileModule(text, {
    fileName: path.replace(/\.[cm]js$/u, ".js"),
    compilerOptions: {
      allowJs: true,
      jsx: ts.JsxEmit.Preserve,
      module: ts.ModuleKind.ESNext,
      removeComments: true,
      target: ts.ScriptTarget.ESNext,
    },
  }).outputText;
}

/** Collects the text of the functions of one file, each beside the top-level names it uses. */
class FunctionTexts {
  functions = new Map();
  #source;
  #top;

  constructor(source) {
    this.#source = source;
    this.#top = topLevelNames(source);
  }

  /** The node's own text, with every named function in it cut out and kept by itself. */
  own(node) {
    const code = this.#source.text;
    const used = new Map();
    let out = "";
    let at = node.getStart(this.#source);
    const walk = (child) => {
      const name = isFunction(child) ? functionName(child) : null;
      if (name !== null) {
        out += `${code.slice(at, child.getStart(this.#source))}<function ${name}>`;
        at = child.end;
        this.add(name, child);
        return;
      }
      if (ts.isIdentifier(child) && this.#top.has(child.text))
        used.set(child.text, this.#top.get(child.text));
      ts.forEachChild(child, walk);
    };
    ts.forEachChild(node, walk);
    const origins = [...used].map(([name, from]) => `${name} is ${from}`).toSorted();
    return [out + code.slice(at, node.end), ...origins].join("\n");
  }

  /** Functions that share a name share a text, so a change to one counts for each of them. */
  add(name, node) {
    const own = this.own(node);
    const known = this.functions.get(name);
    this.functions.set(name, known === undefined ? own : `${known}\n\n${own}`);
  }
}

/**
 * `{ functions, load, exports, modules, quiet }`. `functions`: each name's text, with where the
 * top-level names it uses come from. `load`: the same for the code that runs on load. `exports`:
 * each name it hands out and its origin. `modules`: the modules it imports or passes on. `quiet`:
 * whether loading it only defines things, so that loading it for the first time changes nothing.
 */
export function sourceParts(path, text) {
  const source = ts.createSourceFile(
    path,
    transformed(path, text),
    ts.ScriptTarget.ESNext,
    true,
    ts.ScriptKind.JS,
  );
  const texts = new FunctionTexts(source);
  const load = [];
  const modules = new Set();
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) {
      if (statement.moduleSpecifier !== undefined) modules.add(statement.moduleSpecifier.text);
    } else if (!isFunctionStatement(statement)) load.push(texts.own(statement));
    else if (ts.isFunctionDeclaration(statement)) texts.add(statement.name.text, statement);
    else texts.own(statement);
  }
  return {
    functions: texts.functions,
    load: load.join("\n\n"),
    exports: exportsOf(source),
    modules,
    quiet: source.statements.every(statementIsQuiet),
  };
}
