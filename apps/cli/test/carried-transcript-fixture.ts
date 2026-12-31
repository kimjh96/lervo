/** Line fields that Claude Code writes: when a line was first written decides whose it is. */
const at = (line: string, uuid: string, timestamp: string): string =>
  `${JSON.stringify({ ...(JSON.parse(line) as object), uuid, timestamp })}\n`;

/** How a transcript starts whose session took over the context of an earlier one (ADR-1168). */
export const carriedLines = (lines: readonly string[]): string =>
  [
    { type: "derived-from", sessions: [{ id: "earlier", via: "fork" }] },
    { type: "queue-operation", operation: "enqueue", timestamp: "2026-12-31T05:18:29.156Z" },
  ]
    .map((line) => `${JSON.stringify({ ...line, sessionId: "session" })}\n`)
    .concat(lines.map((line, index) => at(line, `earlier-${index}`, "2026-12-31T05:17:39.419Z")))
    .join("");

/** A line the session that took over wrote itself. */
export const ownLine = (line: string): string => at(line, "own", "2026-12-31T05:18:30.000Z");
