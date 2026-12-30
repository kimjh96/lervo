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

/**
 * The lines only this prompt can hold: the turn it opens replaces the document check, and sets a
 * damaged store aside, as it ends. No command shows either, so they take their room first.
 */
const ONLY_HERE: ReadonlySet<TurnLineKind> = new Set(["governance", "turnEnd"]);

function leftOutLine(lines: readonly TurnLine[]): string {
  const kinds = new Set(lines.map((line) => line.kind));
  return messageText("turnLines.leftOut", {
    items: TURN_LINE_KINDS.filter((kind) => kinds.has(kind))
      .map((kind) => messageText(LEFT_OUT[kind], {}))
      .join("; "),
  });
}

/** The shown lines in the order given, then the one that names what the others were about. */
function addedText(lines: readonly TurnLine[], shown: ReadonlySet<TurnLine>): string {
  const left = lines.filter((line) => !shown.has(line));
  const texts = lines.filter((line) => shown.has(line)).map((line) => line.text);
  if (left.length > 0) texts.push(leftOutLine(left));
  return texts.length === 0 ? "" : `${SEPARATOR}${texts.join("\n")}`;
}

/**
 * The lines that go after `context` within `maximumBytes`, each whole. One that does not fit is left
 * out and the next is still tried, and the last line then names what was left out. A line is added
 * only where there is still room to name every line not added yet, so that last line always fits. The
 * context is cut, and says so itself, when it leaves no room for the lines only this prompt can hold
 * or for the last one.
 */
export function fitTurnLines(
  context: string,
  lines: readonly TurnLine[],
  maximumBytes: number,
): { readonly text: string; readonly shown: readonly TurnLine[] } {
  let base = "";
  let shown: ReadonlySet<TurnLine> = new Set();
  const addWhatFits = (candidates: readonly TurnLine[]) => {
    for (const line of candidates) {
      const more = new Set([...shown, line]);
      if (Buffer.byteLength(`${base}${addedText(lines, more)}`) <= maximumBytes) shown = more;
    }
  };
  if (Buffer.byteLength(`${context}${addedText(lines, new Set(lines))}`) <= maximumBytes)
    return { text: `${context}${addedText(lines, new Set(lines))}`, shown: lines };
  addWhatFits(lines.filter((line) => ONLY_HERE.has(line.kind)));
  base = capContextBytes(context, maximumBytes - Buffer.byteLength(addedText(lines, shown)));
  addWhatFits(lines.filter((line) => !ONLY_HERE.has(line.kind)));
  return {
    text: `${base}${addedText(lines, shown)}`,
    shown: lines.filter((line) => shown.has(line)),
  };
}
