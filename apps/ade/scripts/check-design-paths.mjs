// The stylesheet and HTML side of the design system's shape (ADR-0742, "Checks enforce the shape");
// ESLint keeps the imports it parses. A stylesheet outside a package reaches it only through a
// stylesheet its `exports` map lists, by the package's name; no `composes … from` names a file in
// another folder, since a component's classes are not its public surface; and `index.html` links
// nothing in a package.
import { realpathSync } from "node:fs";
import { access, readdir, readFile } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { missingSource, REPOSITORY_ROOT } from "./interface-sources.mjs";

/** The design system packages by name, each with its folder under `packages/`. */
const PACKAGES = new Map([
  ["@lervo/design-tokens", "packages/design-tokens/"],
  ["@lervo/ui", "packages/ui/"],
]);

/** The directories whose stylesheets and HTML this check reads, the catalog's among them. */
export const DESIGN_PATH_SOURCES = ["apps/ade/", ...PACKAGES.values(), "packages/catalog/"];

/** Folders that hold no one's stylesheet: dependencies, builds, and the native shell. */
const SKIPPED = new Set(["node_modules", "dist", "target", "src-tauri", "generated"]);

/** The subpaths each package's `exports` map lists, `.` as `""`, read from its manifest. */
export async function exportedSubpaths(root) {
  const exported = new Map();
  for (const [name, folder] of PACKAGES) {
    const manifest = JSON.parse(await readFile(join(root, folder, "package.json"), "utf8"));
    exported.set(
      name,
      new Set(Object.keys(manifest.exports).map((key) => key.replace(/^\.\/?/u, ""))),
    );
  }
  return exported;
}

/** The package folder a repository-relative path lies in, or null. */
const packageAt = (path) =>
  [...PACKAGES.values()].find((folder) => path.startsWith(folder)) ?? null;

/** A path the move left behind, or one written into a package's source. */
const SOURCE_PATH = /(?:^|\/)(?:src\/(?:ui|design)\/|packages\/|node_modules\/)/u;

const withoutComments = (css) => css.replace(/\/\*[\s\S]*?\*\//gu, "");

/** The paths a stylesheet names: its `@import`s and its `composes … from`s. */
function stylesheetPaths(css) {
  const source = withoutComments(css);
  return [
    // `url()` takes its path with or without quotes; a bare `@import` takes a quoted string.
    ...[
      ...source.matchAll(/@import\s+(?:url\(\s*(["']?)([^"')\s]+)\1\s*\)|(["'])([^"']+)\3)/gu),
    ].map(([, , inUrl, , quoted]) => ({ path: inUrl ?? quoted, composes: false })),
    ...[...source.matchAll(/composes\s*:[^;}]*?\bfrom\s+["']([^"']+)["']/gu)].map(([, path]) => ({
      path,
      composes: true,
    })),
  ];
}

/**
 * The violations of the stylesheet at `file`, a path relative to the repository's root, whose text
 * is `css`. `exported` is `exportedSubpaths`'s answer.
 */
export function stylesheetPathViolations(css, file, exported) {
  const own = packageAt(file);
  const violations = [];
  for (const { path, composes } of stylesheetPaths(css)) {
    const name = [...PACKAGES.keys()].find((each) => path === each || path.startsWith(`${each}/`));
    if (name !== undefined) {
      if (!exported.get(name).has(path.slice(name.length + 1)))
        violations.push(
          `${file}: ${path} is not in ${name}'s exports map; import a stylesheet it lists (ADR-0742)`,
        );
      else if (composes)
        violations.push(
          `${file}: composes from ${path}, a file in another folder; a component's classes are not its public surface (ADR-0742)`,
        );
      continue;
    }
    if (path.startsWith("@") || /^[a-z]+:/u.test(path)) continue;
    // A path from the root, as Vite reads it, starts at the ADE's folder.
    const target = posix.normalize(
      path.startsWith("/") ? posix.join("apps/ade", path) : posix.join(posix.dirname(file), path),
    );
    const into = packageAt(target);
    if (SOURCE_PATH.test(path) || (into !== null && into !== own))
      violations.push(
        `${file}: ${path} names a design system file by its path; reach it by its package's name through a stylesheet it exports (ADR-0742)`,
      );
    else if (composes && posix.dirname(target) !== posix.dirname(file))
      violations.push(
        `${file}: composes from ${path}, a file in another folder; a component's classes are not its public surface (ADR-0742)`,
      );
  }
  return violations;
}

/** The violations of the HTML at `file`: a `link` or `script` whose path is in the design system. */
export function htmlPathViolations(html, file) {
  // An attribute value is double-quoted, single-quoted, or bare up to a space or `>`.
  return [
    ...html.matchAll(
      /<(link|script)\b[^>]*?\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/giu,
    ),
  ]
    .map(([, tag, double, single, bare]) => [tag, double ?? single ?? bare])
    .filter(([, path]) => SOURCE_PATH.test(path) || /(?:^|\/)@lervo\//u.test(path))
    .map(
      ([tag, path]) =>
        `${file}: <${tag.toLowerCase()}> ${path} points into the design system's source; link the ADE's own files (ADR-0742)`,
    );
}

async function* filesOf(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED.has(entry.name)) yield* filesOf(path);
    } else if (/\.(?:css|html)$/u.test(entry.name)) yield path;
  }
}

/** Every violation under `root`. A directory it reads that is gone rejects. */
export async function checkDesignPaths(root = REPOSITORY_ROOT) {
  const exported = await exportedSubpaths(root);
  const violations = [];
  for (const directory of DESIGN_PATH_SOURCES) {
    const path = join(root, directory);
    try {
      await access(path);
    } catch (error) {
      throw new Error(missingSource(directory), { cause: error });
    }
    for await (const each of filesOf(path)) {
      const file = relative(root, each).split(sep).join("/");
      const text = await readFile(each, "utf8");
      violations.push(
        ...(file.endsWith(".html")
          ? htmlPathViolations(text, file)
          : stylesheetPathViolations(text, file, exported)),
      );
    }
  }
  return violations;
}

// `import.meta.main` is undefined on Node 22.13, the engine floor, so compare the entry path instead.
if (
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const violations = await checkDesignPaths();
  for (const violation of violations) console.error(violation);
  if (violations.length > 0) process.exitCode = 1;
  else console.log("design paths: every stylesheet and HTML path reaches the packages by name");
}
