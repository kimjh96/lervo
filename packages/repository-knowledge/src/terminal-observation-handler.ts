// The retired observation handler (ADR-0700). CLI 0.80.0 wrote a handler around shell calls that
// recorded a session's own GitHub calls. Lervo records none now, so each settings write removes it.
// Only a handler whose whole command is the one Lervo wrote goes; anything else is left and
// reported. The text around it stays byte for byte, the user's comments included.
import { createScanner, type Node, type ParseError, parseTree, SyntaxKind } from "jsonc-parser";

const OBSERVATION_HOOK_EVENTS = ["PreToolUse", "PostToolUse", "PostToolUseFailure"] as const;
const GROUP_KEYS: readonly unknown[] = ["matcher", "hooks"];

/** A command that looks like the retired handler, whoever wrote it. */
const LOOKS_LIKE_OBSERVATION = /--provider\s+[a-z]+\s+--contract\s+\d+\s+--observe(?:\s|$)/u;

interface Span {
  readonly offset: number;
  readonly length: number;
}

const child = (node: Node | undefined, key: string): Node | undefined =>
  node?.type === "object"
    ? node.children?.find((property) => property.children?.[0]?.value === key)?.children?.[1]
    : undefined;

const items = (node: Node | undefined): readonly Node[] =>
  node?.type === "array" ? (node.children ?? []) : [];

function hasComment(text: string, span: Span): boolean {
  const scanner = createScanner(text.slice(span.offset, span.offset + span.length));
  for (let kind = scanner.scan(); kind !== SyntaxKind.EOF; kind = scanner.scan())
    if (kind === SyntaxKind.LineCommentTrivia || kind === SyntaxKind.BlockCommentTrivia)
      return true;
  return false;
}

/** The comma after `span`, else the one before it, within its parent; null when it has neither. */
function commaOf(text: string, span: Span, parent: Span): number | null {
  const end = parent.offset + parent.length;
  const scanner = createScanner(text.slice(0, end));
  let before: number | null = null;
  let depth = 0;
  scanner.setPosition(parent.offset + 1);
  for (;;) {
    const kind = scanner.scan();
    const offset = scanner.getTokenOffset();
    if (kind === SyntaxKind.EOF || offset >= end) return before;
    if (offset >= span.offset && offset < span.offset + span.length) continue;
    if (kind === SyntaxKind.OpenBraceToken || kind === SyntaxKind.OpenBracketToken) depth += 1;
    if (kind === SyntaxKind.CloseBraceToken || kind === SyntaxKind.CloseBracketToken) depth -= 1;
    if (kind !== SyntaxKind.CommaToken || depth !== 0) continue;
    if (offset < span.offset) before = offset;
    // The comma right after it, or, past another element, one that is not its own.
    else return nothingBetween(text, span, offset) ? offset : before;
  }
}

/** Whether only spaces and comments stand between the end of `span` and `offset`. */
function nothingBetween(text: string, span: Span, offset: number): boolean {
  const from = span.offset + span.length;
  const scanner = createScanner(text.slice(from, offset), true);
  return scanner.scan() === SyntaxKind.EOF;
}

/** `text` without `span` and its comma, and without the line they leave blank. */
function without(text: string, span: Span, parent: Span): string {
  const comma = commaOf(text, span, parent);
  const cuts = [span, ...(comma === null ? [] : [{ offset: comma, length: 1 }])];
  let next = text;
  for (const { offset, length } of cuts.toSorted((left, right) => right.offset - left.offset))
    next = next.slice(0, offset) + next.slice(offset + length);
  const at = span.offset - (comma !== null && comma < span.offset ? 1 : 0);
  const start = next.lastIndexOf("\n", at - 1) + 1;
  const end = next.indexOf("\n", at);
  const blank = start > 0 && end >= 0 && next.slice(start, end).trim() === "";
  return blank ? next.slice(0, start) + next.slice(end + 1) : next;
}

/** Whether `text` is one whole JSON document; comments and trailing commas are allowed. */
function reads(text: string): boolean {
  const errors: ParseError[] = [];
  return parseTree(text, errors, { allowTrailingComma: true }) !== undefined && errors.length === 0;
}

/** The next thing to remove at `event`, and what holds it; null when Lervo's handler is gone. */
function nextRemoval(
  text: string,
  event: string,
  command: string,
): { span: Span; parent: Span } | null {
  const groups = child(child(parseTree(text, [], { allowTrailingComma: true }), "hooks"), event);
  for (const group of items(groups)) {
    const hooks = child(group, "hooks");
    const handlers = items(hooks);
    const ours = handlers.filter((handler) => child(handler, "command")?.value === command);
    const removable = ours.filter((handler) => !hasComment(text, handler));
    if (removable.length === 0) continue;
    const keys = (group.children ?? []).map((property) => property.children?.[0]?.value as unknown);
    const whole =
      removable.length === handlers.length &&
      keys.every((key) => GROUP_KEYS.includes(key)) &&
      !hasComment(text, group);
    return whole
      ? { span: group, parent: groups as Node }
      : { span: removable[0] as Node, parent: hooks as Node };
  }
  return null;
}

/**
 * The settings `output` without the handlers whose whole command is `command`, and the events at
 * which a handler that looks like it was left: another command, or one that holds a comment of the
 * user's. Text that does not read is left as it is.
 */
export function removeObservationHandler(
  output: string,
  command: string,
): { content: string; left: string[] } {
  if (!reads(output)) return { content: output, left: [] };
  let content = output;
  const left: string[] = [];
  for (const event of OBSERVATION_HOOK_EVENTS) {
    let removed = false;
    for (;;) {
      const next = nextRemoval(content, event, command);
      if (next === null) break;
      content = without(content, next.span, next.parent);
      removed = true;
    }
    const hooks = child(parseTree(content, [], { allowTrailingComma: true }), "hooks");
    const groups = child(hooks, event);
    const property = groups?.parent;
    if (
      removed &&
      hooks !== undefined &&
      property !== undefined &&
      items(groups).length === 0 &&
      !hasComment(content, property)
    )
      content = without(content, property, hooks);
    const remains = items(groups).some((group) =>
      items(child(group, "hooks")).some((handler) =>
        LOOKS_LIKE_OBSERVATION.test(String(child(handler, "command")?.value ?? "")),
      ),
    );
    if (remains) left.push(event);
  }
  return { content, left };
}
