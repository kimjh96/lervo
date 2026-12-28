// ADR-0742, "Checks enforce the shape": the design system packages are reached only through their
// `exports` maps, and inside them each component keeps one folder whose `index.ts` is its public
// surface. Stylesheet and HTML paths are `apps/ade/scripts/check-design-paths.mjs`'s; this plugin
// reads only the imports ESLint parses.
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";

export const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");

/** The design system packages by name, each with its folder under `packages/`. */
export const DESIGN_PACKAGES = new Map([
  ["@lervo/design-tokens", "design-tokens"],
  ["@lervo/ui", "ui"],
  // The catalog is reached the same way: the site imports its entries by the package root (ADR-0760).
  ["@lervo/catalog", "catalog"],
]);

/** The subpaths each package's `exports` map lists, read from its manifest, `.` as `""`. */
function exportedSubpaths(root) {
  return new Map(
    [...DESIGN_PACKAGES].map(([name, folder]) => {
      const manifest = JSON.parse(
        readFileSync(join(root, "packages", folder, "package.json"), "utf8"),
      );
      return [
        name,
        new Set(Object.keys(manifest.exports).map((key) => key.replace(/^\.\/?/u, ""))),
      ];
    }),
  );
}

const sourcesOf = (node) => {
  const source = node.source;
  return source?.type === "Literal" && typeof source.value === "string" ? source : null;
};

/** The Vitest calls that load or replace a module by its path, as the test alias check reads them. */
const MOCKS = new Set(["mock", "doMock", "unmock", "doUnmock", "importActual", "importMock"]);

/**
 * Calls `check` with every module path the file imports, re-exports, or mocks through Vitest, and
 * the node naming it.
 */
export function visitImports(check) {
  const visit = (node) => {
    const source = sourcesOf(node);
    if (source !== null) check(source.value, source);
  };
  return {
    ImportDeclaration: visit,
    ExportNamedDeclaration: visit,
    ExportAllDeclaration: visit,
    ImportExpression: visit,
    CallExpression(node) {
      const { callee } = node;
      const [path] = node.arguments;
      if (
        callee.type === "MemberExpression" &&
        callee.object.type === "Identifier" &&
        ["vi", "vitest"].includes(callee.object.name) &&
        callee.property.type === "Identifier" &&
        MOCKS.has(callee.property.name) &&
        path?.type === "Literal" &&
        typeof path.value === "string"
      )
        check(path.value, path);
    },
  };
}

/** The package a path lies in, as its folder under `packages/`, or null. */
function packageAt(root, path) {
  const [top, folder] = relative(root, path).split(sep);
  return top === "packages" && [...DESIGN_PACKAGES.values()].includes(folder) ? folder : null;
}

/**
 * A deep import, from any workspace: a path into a design system package other than one its
 * `exports` map lists, or a relative path into its folder from outside it.
 */
export function noDeepImportRule(root = REPOSITORY_ROOT) {
  let exported;
  return {
    meta: {
      type: "problem",
      docs: { description: "Reach a design system package only through its exports map." },
      messages: {
        deepName:
          "{{source}} is not in {{name}}'s exports map; import {{name}} by its root or a stylesheet it exports (ADR-0742).",
        deepPath:
          "{{source}} reaches into packages/{{folder}}/; import it by its package name (ADR-0742).",
      },
      schema: [],
    },
    create(context) {
      exported ??= exportedSubpaths(root);
      const own = packageAt(root, context.filename);
      return visitImports((source, node) => {
        for (const [name] of DESIGN_PACKAGES) {
          if (source !== name && !source.startsWith(`${name}/`)) continue;
          const subpath = source.slice(name.length + 1);
          if (!exported.get(name).has(subpath))
            context.report({ node, messageId: "deepName", data: { source, name } });
          return;
        }
        if (!source.startsWith(".")) return;
        const folder = packageAt(root, resolve(dirname(context.filename), source));
        if (folder !== null && folder !== own)
          context.report({ node, messageId: "deepPath", data: { source, folder } });
      });
    },
  };
}

export const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/u;
const TEST = /\.test\.tsx?$/u;
export const CSS_MODULE = ".module.css";
/** The icon set, the one `.tsx` file a concern folder holds. */
const ICON_SET = join("icons", "icons.tsx");

/** The package's `src/` and the file's place in it, or null for a file outside one. */
function placeOf(root, filename) {
  const folder = packageAt(root, filename);
  if (folder === null) return null;
  const source = join(root, "packages", folder, "src");
  const inside = relative(source, filename);
  if (inside.startsWith("..")) return null;
  const parts = inside.split(sep);
  return { source, parts, folder: parts.length > 1 ? parts[0] : null };
}

/**
 * The shape inside a package's `src/`: only the barrel sits directly in it; a component folder is
 * flat and holds one component and its own stylesheet, and a concern folder no component but the
 * icon set; a module reaches another folder through its `index.ts`, and a CSS module only from its
 * own folder.
 */
export function packageShapeRule(root = REPOSITORY_ROOT) {
  return {
    meta: {
      type: "problem",
      docs: { description: "Keep each design system component in a folder of its own." },
      messages: {
        flatFile:
          "{{file}} sits directly in src/; only the barrel does. Move it into a folder named for its component or concern (ADR-0742).",
        foreignComponent:
          "{{file}} is not named for its folder, {{folder}}/; a component folder holds one component (ADR-0742).",
        nestedFile:
          "{{file}} sits in a subfolder of {{folder}}/; a component folder is flat, with its helpers beside the component (ADR-0742).",
        componentOutsideFolder:
          "{{file}} renders outside a component folder; move it into a PascalCase folder of its name, or add an icon to icons/icons.tsx (ADR-0742).",
        foreignStylesheet:
          "{{file}} is not named for its folder, {{folder}}/; a component's stylesheet is {{folder}}.module.css (ADR-0742).",
        throughIndex:
          "{{source}} reaches into another folder's file; import the folder through its index.ts (ADR-0742).",
        stylesheetOutside:
          "{{source}} is a CSS module of another folder; only a file in its own folder imports it (ADR-0742).",
      },
      schema: [],
    },
    create(context) {
      const place = placeOf(root, context.filename);
      if (place === null) return {};
      const { source, parts, folder } = place;
      const file = basename(context.filename);
      const here = dirname(context.filename);
      const component = folder !== null && PASCAL_CASE.test(folder);
      return {
        Program(node) {
          if (folder === null && file !== "index.ts")
            context.report({ node, messageId: "flatFile", data: { file } });
          if (
            folder !== null &&
            !component &&
            extname(file) === ".tsx" &&
            !TEST.test(file) &&
            parts.join(sep) !== ICON_SET
          )
            context.report({ node, messageId: "componentOutsideFolder", data: { file } });
          if (!component) return;
          if (parts.length > 2) {
            const nested = parts.slice(1).join("/");
            context.report({ node, messageId: "nestedFile", data: { file: nested, folder } });
            return;
          }
          if (extname(file) === ".tsx" && !TEST.test(file) && file !== `${folder}.tsx`)
            context.report({ node, messageId: "foreignComponent", data: { file, folder } });
          // The folder's index.ts answers for what ESLint never reads beside it: its stylesheets, and
          // a subfolder holding only stylesheets.
          if (file !== "index.ts") return;
          for (const sibling of readdirSync(here, { withFileTypes: true }))
            if (sibling.isDirectory())
              context.report({
                node,
                messageId: "nestedFile",
                data: { file: `${sibling.name}/`, folder },
              });
            else if (sibling.name.endsWith(CSS_MODULE) && sibling.name !== `${folder}${CSS_MODULE}`)
              context.report({
                node,
                messageId: "foreignStylesheet",
                data: { file: sibling.name, folder },
              });
        },
        ...visitImports((specifier, node) => {
          if (!specifier.startsWith(".")) return;
          const target = resolve(here, specifier);
          if (dirname(target) === here) {
            const sheet = basename(target);
            if (component && sheet.endsWith(CSS_MODULE) && sheet !== `${folder}${CSS_MODULE}`)
              context.report({
                node,
                messageId: "foreignStylesheet",
                data: { file: sheet, folder },
              });
            return;
          }
          if (specifier.endsWith(CSS_MODULE)) {
            context.report({ node, messageId: "stylesheetOutside", data: { source: specifier } });
            return;
          }
          const into = relative(source, target).split(sep);
          if (into[0] !== ".." && into.length > 1 && into[0] !== folder)
            context.report({ node, messageId: "throughIndex", data: { source: specifier } });
        }),
      };
    },
  };
}

/** The controls a feature view takes from `@lervo/ui` and never draws itself. */
const RAW_CONTROLS = new Set(["button", "input", "select", "textarea"]);
/** The ARIA widget roles: an element that takes one is a control whatever its tag. */
const CONTROL_ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "gridcell",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
]);
/** A pointer press makes an element a control on its own: a person can press it with no tab stop. */
const POINTER_HANDLERS = new Set([
  "onClick",
  "onDoubleClick",
  "onPointerDown",
  "onPointerUp",
  "onMouseDown",
  "onMouseUp",
]);
/** A key handler makes one a control only where it takes focus, as a list that passes keys does not. */
const KEY_HANDLERS = new Set(["onKeyDown", "onKeyUp"]);

/** The value an attribute sets when it is a literal, `true` when it has none, else `undefined`. */
function literalOf(attribute) {
  const { value } = attribute;
  if (value === null) return true;
  if (value.type === "Literal") return value.value;
  if (value.type !== "JSXExpressionContainer") return undefined;
  const { expression } = value;
  if (expression.type === "Literal") return expression.value;
  if (expression.type === "UnaryExpression" && expression.argument.type === "Literal")
    return expression.operator === "-" ? -expression.argument.value : undefined;
  return undefined;
}

/**
 * What makes an element of any tag a control: a widget role, editable content, a pointer press
 * handler, or a place in the tab order together with a key handler. A span with role="button" draws
 * a control as much as a <button> does; reading tags alone let three such spans and divs pass, and
 * counting a press only beside a tab stop let an aria-hidden span with onClick pass (Bora,
 * 2026-12-07).
 */
function controlOf(attributes) {
  const named = new Map();
  for (const attribute of attributes)
    if (attribute.type === "JSXAttribute" && attribute.name.type === "JSXIdentifier")
      named.set(attribute.name.name, attribute);
  const tabIndex = named.get("tabIndex");
  const tabbed = tabIndex !== undefined && !(literalOf(tabIndex) < 0);
  const pressed = [...named.keys()].find((name) => POINTER_HANDLERS.has(name));
  const keyed = [...named.keys()].find((name) => KEY_HANDLERS.has(name));
  const role = named.get("role");
  if (role !== undefined) {
    const value = literalOf(role);
    if (value !== undefined && CONTROL_ROLES.has(String(value).split(/\s+/u)[0]))
      return `role="${value}"`;
    // A role decided at run time is a control's when the element also takes focus or presses.
    if (value === undefined && (tabbed || pressed !== undefined || keyed !== undefined))
      return 'role="…"';
  }
  const editable = named.get("contentEditable");
  if (editable !== undefined && literalOf(editable) !== false && literalOf(editable) !== "false")
    return "contentEditable";
  if (pressed !== undefined) return tabbed ? `tabIndex ${pressed}` : pressed;
  return tabbed && keyed !== undefined ? `tabIndex ${keyed}` : undefined;
}

/**
 * A feature view assembles `@lervo/ui` components and decides only where they sit (ADE design
 * system, "Components"): a control it draws itself sets its own padding, ring, and states, as the
 * question card's Other field did with no padding under its focus ring (pli_4c1ea71f).
 */
export const noRawControlRule = {
  meta: {
    type: "problem",
    docs: { description: "Take every control of a feature view from @lervo/ui." },
    messages: {
      rawControl:
        '<{{element}}> draws a control in a view; use the @lervo/ui component for it, or add one to @lervo/ui with its catalog entry (ADE design system, "Components").',
    },
    schema: [],
  },
  create(context) {
    const report = (node, element) =>
      context.report({ node, messageId: "rawControl", data: { element } });
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier") return;
        const tag = node.name.name;
        if (RAW_CONTROLS.has(tag)) return report(node, tag);
        // Only an element of the platform has a tag; a component's props are its own.
        if (!/^[a-z]/u.test(tag)) return;
        const control = controlOf(node.attributes);
        if (control !== undefined) report(node, `${tag} ${control}`);
      },
      CallExpression(node) {
        const [first] = node.arguments;
        const callee = node.callee.type === "MemberExpression" ? node.callee.property : node.callee;
        if (
          callee.type === "Identifier" &&
          callee.name === "createElement" &&
          first?.type === "Literal" &&
          RAW_CONTROLS.has(first.value)
        )
          report(node, first.value);
      },
    };
  },
};

export const designSystemPlugin = {
  meta: { name: "lervo-design-system" },
  rules: {
    "no-deep-import": noDeepImportRule(),
    "package-shape": packageShapeRule(),
    "no-raw-control": noRawControlRule,
  },
};
