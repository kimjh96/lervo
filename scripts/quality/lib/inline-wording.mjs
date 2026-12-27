// Finds the prose a core or CLI module words in code instead of naming a message of the catalog
// (ADR-1027). Pure: it reads one file's text; Git and the comparison stay with the caller.
import ts from "typescript";

const SOURCE = /^(?:apps\/cli|packages\/[^/]+)\/src\/.*\.[cm]?tsx?$/u;
/** The interface packages word text under the ADE convention, which has its own catalog and rule. */
const INTERFACE = /^packages\/(?:ui|catalog)\//u;

/** Whether a path is core or CLI source, whose wording for a person the catalog owns. */
export const holdsCoreWording = (path) =>
  SOURCE.test(path) && !INTERFACE.test(path) && !path.endsWith(".d.ts");

/** Text for a model or for a program is no wording for a person; its declaration says so. */
const READERS = ["model", "program"];

const READER_TAG = "reader";
const WORD = "[A-Za-z][A-Za-z'’-]*";
/** Three words in a row, the smallest run that reads as a sentence and not as a name. */
const PROSE = new RegExp(`${WORD}[,;:]? ${WORD}[,;:]? ${WORD}`, "u");
const SQL =
  /^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|PRAGMA|WITH|BEGIN|ORDER|WHERE|FROM|AND|JOIN|LEFT|ON)\b/u;
/** Code quoted in a text, and a line that is one Lervo command, name things and word nothing. */
const QUOTED_CODE = /`[^`\n]*`/gu;
const COMMAND_LINE = /^\s*lervo .*$/gmu;

const isProse = (text) =>
  !SQL.test(text) && PROSE.test(text.replace(QUOTED_CODE, "`").replace(COMMAND_LINE, ""));

function literalText(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (!ts.isTemplateExpression(node)) return null;
  return node.head.text + node.templateSpans.map((span) => `{}${span.literal.text}`).join("");
}

/** The reader a declaration or statement names in its own JSDoc, or null when it names none. */
function declaredReader(node) {
  for (const doc of node.jsDoc ?? [])
    for (const tag of doc.tags ?? []) {
      if (tag.tagName.text !== READER_TAG) continue;
      const comment = (ts.getTextOfJSDocComment(tag.comment) ?? "").trim();
      const [reader = "", ...reason] = comment.split(/\s+/u);
      return { reader, valid: READERS.includes(reader) && reason.length > 0, position: tag.pos };
    }
  return null;
}

/**
 * Every prose text of `content`, with its line, whether a `throw` holds it, and its reader:
 * "model" or "program" where the nearest marked declaration around it says so, else "person".
 * `invalidMarks` are the lines of marks that name no known reader or give no reason.
 */
export function readInlineWording(path, content) {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true);
  const lineOf = (position) => source.getLineAndCharacterOfPosition(position).line + 1;
  const texts = [];
  const invalidMarks = [];
  const visit = (node, thrown, reader) => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    const mark = declaredReader(node);
    if (mark !== null && !mark.valid) invalidMarks.push(lineOf(mark.position));
    const readBy = mark?.valid === true ? mark.reader : reader;
    const inThrow = thrown || ts.isThrowStatement(node);
    const text = literalText(node);
    if (text !== null && isProse(text))
      texts.push({ text, line: lineOf(node.getStart(source)), thrown: inThrow, reader: readBy });
    ts.forEachChild(node, (child) => visit(child, inThrow, readBy));
  };
  visit(source, false, "person");
  return { texts, invalidMarks };
}

/**
 * The person-read texts `head` holds more often than `base` does, over all the files of a change
 * together: a text that only moved or whose file was split is not new, a copy of one is.
 */
export function newWording(base, head) {
  const known = new Map();
  for (const { text, reader } of base)
    if (reader === "person") known.set(text, (known.get(text) ?? 0) + 1);
  return head.filter(({ text, reader }) => {
    if (reader !== "person") return false;
    const left = known.get(text) ?? 0;
    if (left > 0) known.set(text, left - 1);
    return left === 0;
  });
}
