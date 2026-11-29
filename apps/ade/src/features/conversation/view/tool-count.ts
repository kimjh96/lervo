import type { ToolDetail } from "@lervo/session-host-contract";
import type { MessageDescriptor } from "react-intl";

type Counts = NonNullable<ToolDetail["counts"]>;

/** The count a tool line shows at its end, and the values its message reads. */
export interface ToolCount {
  readonly message: MessageDescriptor;
  readonly values: Readonly<Record<string, number | string>>;
}

/**
 * A tool line's count, in the unit of what the call read (ADE session-host protocol, "Tool
 * detail"), or undefined when the provider reported none. Lines added and removed show apart.
 */
export function toolCount(counts: Counts): ToolCount | undefined {
  switch (counts.kind) {
    case "image":
      // A size reads as pixels, without the grouping a count has.
      return counts.width !== undefined && counts.height !== undefined
        ? {
            message: { id: "conversation.tool.image.size" },
            values: { width: String(counts.width), height: String(counts.height) },
          }
        : { message: { id: "conversation.tool.image" }, values: {} };
    case "pdf":
      return { message: { id: "conversation.tool.pdf" }, values: {} };
    case "notebook":
      return counts.cells === undefined
        ? { message: { id: "conversation.tool.notebook" }, values: {} }
        : { message: { id: "conversation.tool.notebook.cells" }, values: { count: counts.cells } };
    case "unchanged":
      return { message: { id: "conversation.tool.unchanged" }, values: {} };
    case undefined:
      break;
  }
  const { lines, startLine, totalLines, matches, files } = counts;
  if (lines !== undefined && startLine !== undefined && totalLines !== undefined) {
    if (lines === 0)
      return { message: { id: "conversation.tool.lines.past" }, values: { total: totalLines } };
    if (lines === 1)
      return {
        message: { id: "conversation.tool.lines.single" },
        values: { first: startLine, total: totalLines },
      };
    return {
      message: { id: "conversation.tool.lines.range" },
      values: { first: startLine, last: startLine + lines - 1, total: totalLines },
    };
  }
  if (matches !== undefined)
    return files === undefined || matches === 0
      ? { message: { id: "conversation.tool.matches" }, values: { count: matches } }
      : { message: { id: "conversation.tool.matches.files" }, values: { matches, files } };
  if (files !== undefined)
    return counts.complete === false
      ? { message: { id: "conversation.tool.files.listed" }, values: { count: files } }
      : { message: { id: "conversation.tool.files" }, values: { count: files } };
  if (lines !== undefined)
    return totalLines === undefined
      ? { message: { id: "conversation.tool.lines" }, values: { count: lines } }
      : {
          message: { id: "conversation.tool.lines.part" },
          values: { count: lines, total: totalLines },
        };
  return undefined;
}
