import ts from "typescript";

/**
 * A module whose statements are all re-exports (`export … from "…"`) holds no logic, so it has
 * no responsibility for a structural review to judge. The TypeScript parser reads the
 * statements, so comments, strings, and line terminators split them exactly as JavaScript does.
 * Anything else — an import, a declaration, an `export const`, a local `export { x }`, or text
 * the parser reports as a syntax error — makes it an ordinary module again. Rust or any other
 * language never parses as one.
 */
export function isReexportFacade(path, content) {
  const { diagnostics } = ts.transpileModule(content, { fileName: path, reportDiagnostics: true });
  if (diagnostics?.length !== 0) return false;
  return ts
    .createSourceFile(path, content, ts.ScriptTarget.Latest)
    .statements.every(
      (statement) => ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined,
    );
}
