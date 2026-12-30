import { existsSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import {
  CSS_MODULE,
  PASCAL_CASE,
  REPOSITORY_ROOT,
  visitImports,
} from "./eslint-design-system-rule.mjs";

/** The calls that make a component of what they are given. */
const COMPONENT_MAKERS = new Set(["memo", "forwardRef", "lazy"]);
/** What a component's file is named when it loads the component's own chunk late. */
const LATE = "Lazy";

/** The classes a class component extends. */
const COMPONENT_BASES = new Set(["Component", "PureComponent"]);

/** The last name of a plain or member reference: `memo` of both `memo` and `React.memo`. */
function lastName(node) {
  return node?.type === "MemberExpression" ? node.property.name : node?.name;
}

/** A value without the type assertions around it. */
function withoutTypes(value) {
  let inner = value;
  while (inner?.type.startsWith("TS") && inner.expression) inner = inner.expression;
  return inner;
}

function isMakerCall(value) {
  return value.type === "CallExpression" && COMPONENT_MAKERS.has(lastName(value.callee));
}

/** The name a value carries itself: its own, or that of what a maker is given; null without one. */
function nameOf(value) {
  const inner = withoutTypes(value);
  if (!inner) return null;
  if (inner.type === "Identifier") return inner.name;
  return isMakerCall(inner) ? nameOf(inner.arguments[0]) : (inner.id?.name ?? null);
}

/**
 * Whether a value is a component under the name it goes by: a function, a maker's call, a class of
 * a component base, or a name of the module's that stands for one. A name follows `bindings`.
 */
function isComponent(value, name, bindings, followed = new Set()) {
  const inner = withoutTypes(value);
  if (!inner || !PASCAL_CASE.test(name)) return false;
  switch (inner.type) {
    case "ArrowFunctionExpression":
    case "FunctionDeclaration":
    case "FunctionExpression":
      return true;
    case "ClassDeclaration":
    case "ClassExpression":
      return COMPONENT_BASES.has(lastName(inner.superClass));
    case "Identifier":
      if (followed.has(inner.name)) return false;
      followed.add(inner.name);
      return isComponent(bindings.get(inner.name), inner.name, bindings, followed);
    default:
      return isMakerCall(inner);
  }
}

/** The names one top-level statement binds, each with its value; a type of the same name is none. */
function bindingsOf(declaration) {
  if (declaration?.type === "VariableDeclaration")
    return declaration.declarations.map(({ id, init }) => [id.name, init]);
  const binds =
    declaration?.type === "FunctionDeclaration" || declaration?.type === "ClassDeclaration";
  return binds && declaration.id ? [[declaration.id.name, declaration]] : [];
}

/** What a module exports of its own: each value under the name it goes by. */
function exportsOf(statement, fileName) {
  const { type, declaration } = statement;
  if (type === "ExportDefaultDeclaration") return [[nameOf(declaration) ?? fileName, declaration]];
  if (type !== "ExportNamedDeclaration" || statement.source) return [];
  if (declaration) return bindingsOf(declaration);
  return statement.specifiers.map(({ local, exported }) => [
    exported.name === "default" ? local.name : exported.name,
    local,
  ]);
}

/** The names a component's value stands for: a name's own, and that of what a maker is given. */
function wrappedNames(value, bindings, wrapped = new Set()) {
  const inner = withoutTypes(value);
  if (inner?.type === "Identifier" && !wrapped.has(inner.name)) {
    wrapped.add(inner.name);
    wrappedNames(bindings.get(inner.name), bindings, wrapped);
  } else if (inner && isMakerCall(inner)) wrappedNames(inner.arguments[0], bindings, wrapped);
  return wrapped;
}

/**
 * The names of the components a module exports, and of those it only declares. One that an export
 * wraps, such as the `RowInner` of `export const Row = memo(RowInner)`, is that export's own.
 */
function moduleComponents(program, fileName) {
  const bindings = new Map(
    program.body.flatMap((statement) => bindingsOf(statement.declaration ?? statement)),
  );
  const components = (named) => named.filter(([name, value]) => isComponent(value, name, bindings));
  const exported = components(program.body.flatMap((statement) => exportsOf(statement, fileName)));
  const own = new Set(
    exported.flatMap(([name, value]) => [name, ...wrappedNames(value, bindings)]),
  );
  return {
    exported: [...new Set(exported.map(([name]) => name))],
    hidden: components([...bindings])
      .map(([name]) => name)
      .filter((name) => !own.has(name)),
  };
}

/**
 * The name a component without one goes by: its file's, in PascalCase. Only a `.tsx` file draws,
 * so elsewhere a nameless value is no component.
 */
function nameFromFile(file) {
  if (!file.endsWith(".tsx")) return "";
  return file
    .slice(0, -".tsx".length)
    .split(/[^A-Za-z0-9]+/u)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
}

/** The sources whose components each take a folder. */
const COMPONENT_SOURCES = [
  join("apps", "ade", "src"),
  join("packages", "catalog", "src"),
  join("packages", "ui", "src"),
];

/**
 * A component's place in the ADE interface, the catalog, and `@lervo/ui` (ADE convention, "Component folders"):
 * the one component a module declares is in a flat folder of its name, whatever else the folder
 * holds beside it. The rule reads what a module declares, so a helper keeps any name and place. A
 * component made by another call than `COMPONENT_MAKERS` names is not seen. The folder has an
 * `index.ts`, and other folders import only that. `exists` tells whether a path is there.
 */
export function componentFolderRule(root = REPOSITORY_ROOT, exists = existsSync) {
  return {
    meta: {
      type: "problem",
      docs: {
        description:
          "Keep each component of the ADE, the catalog, and @lervo/ui in its own folder.",
      },
      messages: {
        outsideFolder:
          '{{name}} is a component outside its own folder; move it to {{name}}/{{name}}.tsx with the files only it uses (ADE convention, "Component folders").',
        manyComponents:
          '{{file}} exports {{count}} components ({{names}}); give each its own folder (ADE convention, "Component folders").',
        hiddenComponent:
          '{{file}} also declares {{names}}; move each to a folder of its own (ADE convention, "Component folders").',
        nestedFile:
          '{{file}} is in a subfolder of {{folder}}/; a component folder is flat (ADE convention, "Component folders").',
        foreignStylesheet:
          '{{file}} is not in {{name}}/, the folder of the component it is named for (ADE convention, "Component folders").',
        borrowedStylesheet:
          '{{file}} is the stylesheet of {{name}} alone; give this component its own, or share a kebab-case one (ADE convention, "Component folders").',
        missingIndex:
          '{{name}}/ has no index.ts; add one that exports what other modules use of it (ADE convention, "Component folders").',
        throughIndex:
          '{{source}} reaches into the folder of {{name}}; import the folder, through its index.ts (ADE convention, "Component folders").',
      },
      schema: [],
    },
    create(context) {
      const inside = COMPONENT_SOURCES.map((source) =>
        relative(join(root, source), context.filename),
      ).find((path) => !path.startsWith(".."));
      if (inside === undefined) return {};
      const parts = inside.split(sep);
      const file = parts.at(-1);
      const folder = parts.at(-2);
      return {
        Program(node) {
          const around = parts.slice(0, -2).find((part) => PASCAL_CASE.test(part));
          if (around !== undefined)
            context.report({ node, messageId: "nestedFile", data: { file, folder: around } });
          const { hidden, exported } = moduleComponents(node, nameFromFile(file));
          if (hidden.length > 0)
            context.report({
              node,
              messageId: "hiddenComponent",
              data: { file, names: hidden.join(", ") },
            });
          if (exported.length > 1)
            context.report({
              node,
              messageId: "manyComponents",
              data: { file, count: exported.length, names: exported.join(", ") },
            });
          else if (exported.length === 1) {
            const [name] = exported;
            const own = file === `${name}.tsx` || file === `${LATE}${name}.tsx`;
            if (folder !== name || !own)
              context.report({ node, messageId: "outsideFolder", data: { name } });
            else if (!exists(join(dirname(context.filename), "index.ts")))
              context.report({ node, messageId: "missingIndex", data: { name } });
          }
        },
        ...visitImports((specifier, node) => {
          if (!specifier.startsWith(".")) return;
          const target = resolve(dirname(context.filename), specifier);
          if (!specifier.endsWith(CSS_MODULE)) {
            const owner = dirname(target);
            if (PASCAL_CASE.test(basename(owner)) && owner !== dirname(context.filename))
              context.report({
                node,
                messageId: "throughIndex",
                data: { source: specifier, name: basename(owner) },
              });
            return;
          }
          const name = basename(target, CSS_MODULE);
          if (!PASCAL_CASE.test(name)) return;
          const owner = dirname(target);
          const data = { file: basename(target), name };
          if (basename(owner) !== name)
            context.report({ node, messageId: "foreignStylesheet", data });
          else if (owner !== dirname(context.filename))
            context.report({ node, messageId: "borrowedStylesheet", data });
        }),
      };
    },
  };
}

/** The pages the ADE's headless checks open. */
const HARNESS = join("apps", "ade", "test", "harness");

/**
 * A check's page draws the app's components and never takes their stylesheets: a page that rebuilt a
 * component's box from its classes kept passing after the component changed, or its class was gone.
 */
export function harnessStylesheetRule(root = REPOSITORY_ROOT) {
  return {
    meta: {
      type: "problem",
      docs: { description: "Keep a component's stylesheet out of the ADE's check pages." },
      messages: {
        ownersStylesheet:
          '{{file}} belongs to a component; draw the component instead of its class (ADE convention, "Component folders").',
      },
      schema: [],
    },
    create(context) {
      const harness = join(root, HARNESS) + sep;
      if (!context.filename.startsWith(harness)) return {};
      return visitImports((specifier, node) => {
        if (!specifier.endsWith(CSS_MODULE)) return;
        const own =
          specifier.startsWith(".") &&
          resolve(dirname(context.filename), specifier).startsWith(harness);
        if (!own)
          context.report({
            node,
            messageId: "ownersStylesheet",
            data: { file: basename(specifier) },
          });
      });
    },
  };
}

export const componentFolderPlugin = {
  meta: { name: "lervo-component-folder" },
  rules: {
    "component-folder": componentFolderRule(),
    "harness-stylesheet": harnessStylesheetRule(),
  },
};
