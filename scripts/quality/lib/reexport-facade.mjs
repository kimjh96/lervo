const facadeExtensions = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);
const reexportStatement =
  /^export\s+(?:type\s+)?(?:\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^{}]*\})\s+from\s+(?:"[^"\n]*"|'[^'\n]*')$/u;

/**
 * Code with comments removed. Strings are kept whole, so a `//` inside a module specifier is not
 * read as a comment. Template literals are kept too; a module holding one is no facade anyway.
 */
function withoutComments(content) {
  let code = "";
  let index = 0;
  while (index < content.length) {
    const character = content[index];
    const next = content[index + 1];
    if (character === "/" && next === "/") {
      const end = content.indexOf("\n", index);
      index = end === -1 ? content.length : end;
      continue;
    }
    if (character === "/" && next === "*") {
      const end = content.indexOf("*/", index + 2);
      index = end === -1 ? content.length : end + 2;
      code += " ";
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      let end = index + 1;
      while (end < content.length && content[end] !== character)
        end += content[end] === "\\" ? 2 : 1;
      code += content.slice(index, end + 1);
      index = end + 1;
      continue;
    }
    code += character;
    index += 1;
  }
  return code;
}

/**
 * A module of re-export statements only (`export … from "…"`, each ending in `;`) holds no
 * logic, so it has no responsibility for a structural review to judge. Anything else in it — an
 * import, a declaration, an `export const`, a statement without its `;` — makes it an ordinary
 * module again.
 */
export function isReexportFacade(path, content) {
  if (!facadeExtensions.has(path.slice(path.lastIndexOf(".")))) return false;
  const code = withoutComments(content).trim();
  if (code.length === 0 || !code.endsWith(";")) return false;
  return code
    .slice(0, -1)
    .split(";")
    .every((statement) => reexportStatement.test(statement.trim().replace(/\s+/gu, " ")));
}
