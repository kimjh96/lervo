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

/** Whether a declaration's value is a component when its name is one's: a function, or a maker's call. */
function makesComponent(value) {
  if (value?.type === "ArrowFunctionExpression" || value?.type === "FunctionExpression")
    return true;
  if (value?.type !== "CallExpression") return false;
  const { callee } = value;
  const name = callee.type === "MemberExpression" ? callee.property.name : callee.name;
  return COMPONENT_MAKERS.has(name);
}

/** The components one top-level statement declares: PascalCase functions, by declaration or value. */
function componentsOf(declaration) {
  if (declaration?.type === "FunctionDeclaration")
    return PASCAL_CASE.test(declaration.id?.name ?? "") ? [declaration.id.name] : [];
  if (declaration?.type !== "VariableDeclaration") return [];
  return declaration.declarations
    .filter(({ id, init }) => PASCAL_CASE.test(id.name ?? "") && makesComponent(init))
    .map(({ id }) => id.name);
}

/** A module's own components, and the names of those it exports. */
function moduleComponents(program) {
  const declared = [];
  const exported = new Set();
  for (const statement of program.body) {
    const { type, declaration } = statement;
    const names = componentsOf(
      type === "ExportNamedDeclaration" || type === "ExportDefaultDeclaration"
        ? declaration
        : statement,
    );
    declared.push(...names);
    if (declaration) for (const name of names) exported.add(name);
    if (type === "ExportDefaultDeclaration" && declaration.type === "Identifier")
      exported.add(declaration.name);
    if (type === "ExportNamedDeclaration" && statement.source === null)
      for (const { local } of statement.specifiers) exported.add(local.name);
  }
  return { declared, exported: declared.filter((name) => exported.has(name)) };
}

/** The sources outside `packages/ui` whose components each take a folder. */
const COMPONENT_SOURCES = [join("apps", "ade", "src"), join("packages", "catalog", "src")];

/**
 * A component's place in the ADE interface and the catalog (ADE convention, "Component folders"):
 * the one component a module exports is in a flat folder of its name, whatever else the folder
 * holds beside it. The rule reads what a module declares, so a helper keeps any name and place.
 */
export function componentFolderRule(root = REPOSITORY_ROOT) {
  return {
    meta: {
      type: "problem",
      docs: { description: "Keep each component of the ADE and the catalog in its own folder." },
      messages: {
        outsideFolder:
          '{{name}} is a component outside its own folder; move it to {{name}}/{{name}}.tsx with the files only it uses (ADE convention, "Component folders").',
        manyComponents:
          '{{file}} exports {{count}} components ({{names}}); give each its own folder (ADE convention, "Component folders").',
        hiddenComponent:
          '{{file}} exports no component but declares {{names}}; move each to its own folder (ADE convention, "Component folders").',
        nestedFile:
          '{{file}} is in a subfolder of {{folder}}/; a component folder is flat (ADE convention, "Component folders").',
        foreignStylesheet:
          '{{file}} is not in {{name}}/, the folder of the component it is named for (ADE convention, "Component folders").',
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
          const { declared, exported } = moduleComponents(node);
          const names = (exported.length === 0 ? declared : exported).join(", ");
          if (exported.length > 1)
            context.report({
              node,
              messageId: "manyComponents",
              data: { file, count: exported.length, names },
            });
          else if (exported.length === 0 && declared.length > 0)
            context.report({ node, messageId: "hiddenComponent", data: { file, names } });
          else if (exported.length === 1) {
            const [name] = exported;
            const own = file === `${name}.tsx` || file === `${LATE}${name}.tsx`;
            if (folder !== name || !own)
              context.report({ node, messageId: "outsideFolder", data: { name } });
          }
        },
        ...visitImports((specifier, node) => {
          if (!specifier.startsWith(".") || !specifier.endsWith(CSS_MODULE)) return;
          const target = resolve(dirname(context.filename), specifier);
          const name = basename(target, CSS_MODULE);
          if (PASCAL_CASE.test(name) && basename(dirname(target)) !== name)
            context.report({
              node,
              messageId: "foreignStylesheet",
              data: { file: basename(target), name },
            });
        }),
      };
    },
  };
}

export const componentFolderPlugin = {
  meta: { name: "lervo-component-folder" },
  rules: { "component-folder": componentFolderRule() },
};
