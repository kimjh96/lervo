// Every part of the changed lines that can be taken out alone, each as one edit (ADR-1090).
// The list follows the syntax and nothing else: no file, name, or past mistake is written here.
import ts from "typescript";

const SHOWN_CHARACTERS = 120;
const LOGIC = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

const oneLine = (text) => text.replace(/\s+/gu, " ").slice(0, SHOWN_CHARACTERS);

/** Collects the edits of one file; a part counts when one of its lines changed. */
class PartList {
  constructor(file, text, changedLines) {
    this.file = file;
    this.text = text;
    this.changedLines = changedLines;
    this.source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    this.parts = [];
  }

  lineAt(position) {
    return this.source.getLineAndCharacterOfPosition(position).line + 1;
  }

  textOf(node) {
    return this.text.slice(node.getStart(), node.end);
  }

  changed(node) {
    const last = this.lineAt(node.end);
    for (let line = this.lineAt(node.getStart()); line <= last; line += 1)
      if (this.changedLines.has(line)) return true;
    return false;
  }

  /** Puts `to` where `node` stands. `at` is the piece that is lost, when it is not all of `node`. */
  replace(node, how, to, at = node) {
    if (!this.changed(at) || this.textOf(node) === to) return;
    this.parts.push({
      file: this.file,
      line: this.lineAt(at.getStart()),
      start: node.getStart(),
      end: node.end,
      to,
      how,
      was: oneLine(this.textOf(node)),
    });
  }

  /** Takes each changed member out of a list, with the comma that belongs to it. */
  removeMembers(members, how) {
    for (const [index, member] of members.entries()) {
      if (!this.changed(member)) continue;
      const first = index === 0;
      // Alone in its list, it goes with the comma after it, which would stand for no member.
      const next = members[1]?.getStart() ?? members.end;
      this.parts.push({
        file: this.file,
        line: this.lineAt(member.getStart()),
        start: first ? member.getStart() : members[index - 1].end,
        end: first ? next : member.end,
        to: "",
        how,
        was: oneLine(this.textOf(member)),
      });
    }
  }
}

function statementParts(list, node) {
  if (ts.isExpressionStatement(node) || ts.isThrowStatement(node))
    list.replace(node, "left out", ";");
  else if (ts.isReturnStatement(node) && node.expression === undefined)
    list.replace(node, "left out", ";");
  else if (ts.isIfStatement(node)) {
    list.replace(node.expression, "never", "false");
    list.replace(node.expression, "always", "true");
  } else if (ts.isWhileStatement(node)) list.replace(node.expression, "never", "false");
}

function expressionParts(list, node) {
  if (ts.isConditionalExpression(node)) {
    list.replace(node, "always the first", `(${list.textOf(node.whenTrue)})`, node.condition);
    list.replace(node, "always the second", `(${list.textOf(node.whenFalse)})`, node.condition);
  } else if (ts.isBinaryExpression(node) && LOGIC.has(node.operatorToken.kind)) {
    list.replace(node, "without the right side", `(${list.textOf(node.left)})`, node.right);
    list.replace(node, "without the left side", `(${list.textOf(node.right)})`, node.left);
  } else if (node.operator === ts.SyntaxKind.ExclamationToken)
    list.replace(node, "without the not", list.textOf(node.operand));
  else if (ts.isAwaitExpression(node))
    list.replace(node, "without waiting", `(${list.textOf(node.expression)})`);
  else if (ts.isArrayLiteralExpression(node)) list.removeMembers(node.elements, "element left out");
  else if (ts.isObjectLiteralExpression(node))
    list.removeMembers(node.properties, "property left out");
  else if (ts.isTemplateExpression(node))
    for (const span of node.templateSpans) list.replace(span.expression, "empty text", '""');
  else if (ts.isCallExpression(node)) callParts(list, node);
}

function callParts(list, node) {
  for (const argument of node.arguments)
    if (!ts.isFunctionLike(argument)) list.replace(argument, "argument unset", "undefined");
  if (ts.isPropertyAccessExpression(node.expression) && !ts.isExpressionStatement(node.parent))
    list.replace(
      node,
      "call left out",
      list.textOf(node.expression.expression),
      node.expression.name,
    );
}

/** The removable parts of `text` that stand on `changedLines` (a set of 1-based line numbers). */
export function changedParts(file, text, changedLines) {
  const list = new PartList(file, text, changedLines);
  const visit = (node) => {
    statementParts(list, node);
    expressionParts(list, node);
    ts.forEachChild(node, visit);
  };
  visit(list.source);
  return list.parts;
}

export const withoutPart = (text, part) =>
  text.slice(0, part.start) + part.to + text.slice(part.end);

/** Whether `text` is a program at all. One that is not fails every test, whatever the tests look at. */
export function isProgram(file, text) {
  const { diagnostics } = ts.transpileModule(text, { fileName: file, reportDiagnostics: true });
  return diagnostics.length === 0;
}

/** The names a file exports, by which a test is taken to be about it. */
export function exportedNames(file, text) {
  const { source } = new PartList(file, text, new Set());
  const names = new Set();
  for (const statement of source.statements) {
    const exported = ts
      .getModifiers(statement)
      ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
    if (exported !== true) continue;
    const declared = ts.isVariableStatement(statement)
      ? statement.declarationList.declarations
      : [statement];
    for (const { name } of declared)
      if (name !== undefined && ts.isIdentifier(name)) names.add(name.text);
  }
  return [...names];
}
