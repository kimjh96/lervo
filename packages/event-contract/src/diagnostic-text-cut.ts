const CUT_MARK = "…";

/**
 * Diagnostic text within a byte bound: whole when it fits, else its start and a mark that says it
 * was cut. No character is split.
 */
export function cutDiagnosticText(text: string, maximumBytes: number): string {
  if (Buffer.byteLength(text) <= maximumBytes) return text;
  let room = maximumBytes - Buffer.byteLength(CUT_MARK);
  let kept = "";
  for (const character of text) {
    room -= Buffer.byteLength(character);
    if (room < 0) break;
    kept += character;
  }
  return `${kept.trimEnd()}${CUT_MARK}`;
}
