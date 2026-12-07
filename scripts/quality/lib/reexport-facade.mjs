import ts from "typescript";

// Any file URL directory stands for the repository root; only what stays under it matters.
const repositoryUrl = new URL("file:///repository/");

// A package name as npm writes it, optionally scoped, with a subpath of plain names.
const packageSpecifier =
  /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9._~-]+)*$/u;

/**
 * Whether `specifier`, written in the module at repository path `path`, names code the review
 * already reaches: a relative path that stays inside the repository, whose module is reviewed on
 * its own, or a package by name. A URL (`data:`, `file:`, `http:`, `node:`), an absolute path, a
 * subpath import (`#…`), or a relative path that leaves the repository names code no review of
 * this repository reads, so a re-export of it is no facade.
 */
function namesReviewedCode(path, specifier) {
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    // Node resolves a relative specifier as a URL against the module's file URL, where `%2e%2e`
    // is `..` and `\` is `/`; read it the same way, never as a plain path.
    const module = new URL(path.split("/").map(encodeURIComponent).join("/"), repositoryUrl);
    const target = new URL(specifier, module);
    return target.href.startsWith(repositoryUrl.href);
  }
  return packageSpecifier.test(specifier);
}

/**
 * A module whose statements are all re-exports (`export … from "…"`) of code the review already
 * reaches holds no logic, so it has no responsibility for a structural review to judge. The
 * TypeScript parser reads the statements, so comments, strings, and line terminators split them
 * exactly as JavaScript does. Anything else — an import, a declaration, an `export const`, a
 * local `export { x }`, an import attribute, a specifier that carries or names code outside the
 * repository (`namesReviewedCode`), or text the parser reports as a syntax error — makes it an
 * ordinary module again. Rust or any other language never parses as one.
 */
export function isReexportFacade(path, content) {
  const { diagnostics } = ts.transpileModule(content, { fileName: path, reportDiagnostics: true });
  if (diagnostics?.length !== 0) return false;
  return ts
    .createSourceFile(path, content, ts.ScriptTarget.Latest)
    .statements.every(
      (statement) =>
        ts.isExportDeclaration(statement) &&
        statement.attributes === undefined &&
        statement.moduleSpecifier !== undefined &&
        namesReviewedCode(path, statement.moduleSpecifier.text),
    );
}
