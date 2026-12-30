// The lines a turn is shown while they fit its budget (ADR-0549, ADR-0716), and the one line that
// says which of them did not fit and where to read them (pli_8abcee9f).
import { messageText } from "@lervo/message-catalog";

import { capContextBytes } from "./terminal-context-budget.js";

/** What a line is about, in the order the lines are given. Each has its own words when left out. */
const TURN_LINE_KINDS = [
  "pointer",
  "repeat",
  "governance",
  "unlinked",
  "turnEnd",
  "summary",
  "suspect",
  "learned",
  "work",
] as const;
type TurnLineKind = (typeof TURN_LINE_KINDS)[number];

export interface TurnLine {
  readonly kind: TurnLineKind;
  readonly text: string;
}

const SEPARATOR = "\n\n";

/** The left-out line's part for each kind: what it was about, and where to read it. */
const LEFT_OUT = {
  pointer: "turnLines.pointer",
  repeat: "turnLines.repeat",
  governance: "turnLines.governance",
  unlinked: "turnLines.unlinked",
  turnEnd: "turnLines.turnEnd",
  summary: "turnLines.summary",
  suspect: "turnLines.suspect",
  learned: "turnLines.learned",
  work: "turnLines.work",
} as const satisfies Record<TurnLineKind, string>;

function leftOutLine(kinds: ReadonlySet<TurnLineKind>): string {
  return messageText("turnLines.leftOut", {
    items: TURN_LINE_KINDS.filter((kind) => kinds.has(kind))
      .map((kind) => messageText(LEFT_OUT[kind], {}))
      .join("; "),
  });
}

/**
 * The lines that go after `context` within `maximumBytes`: each whole, in order. One that does not
 * fit is left out and the next is still tried, and the last line then names what was left out. A
 * line is added only where there is still room to name every line not added yet, so that last line
 * always fits. A context that leaves no room even for it is cut to make some, and says so itself.
 */
export function fitTurnLines(
  context: string,
  lines: readonly TurnLine[],
  maximumBytes: number,
): { readonly text: string; readonly shown: readonly TurnLine[] } {
  const joined = (texts: readonly string[]) =>
    texts.length === 0 ? context : `${context}${SEPARATOR}${texts.join("\n")}`;
  const fits = (texts: readonly string[]) => Buffer.byteLength(joined(texts)) <= maximumBytes;
  const all = lines.map((line) => line.text);
  if (fits(all)) return { text: joined(all), shown: lines };
  const left = new Set<TurnLineKind>();
  const notShown = (from: number) =>
    leftOutLine(new Set([...left, ...lines.slice(from).map((line) => line.kind)]));
  const reserved = notShown(0);
  if (!fits([reserved])) {
    const room = maximumBytes - Buffer.byteLength(`${SEPARATOR}${reserved}`);
    return { text: `${capContextBytes(context, room)}${SEPARATOR}${reserved}`, shown: [] };
  }
  const shown: TurnLine[] = [];
  for (const [index, line] of lines.entries())
    if (fits([...shown.map((item) => item.text), line.text, notShown(index + 1)])) shown.push(line);
    else left.add(line.kind);
  return {
    text: joined([...shown.map((item) => item.text), leftOutLine(left)]),
    shown,
  };
}
