import {
  type ConversationItem,
  lervoCommandIds,
  readLervoShellLine,
  type ToolDetail,
} from "@lervo/session-host-contract";
import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";

import { LervoSentence } from "../LervoSentence/LervoSentence";
import { toolCount } from "./tool-count";
import shared from "../tool-lines.module.css";
import styles from "./ToolSummary.module.css";
import { ToolSubject } from "../ToolSubject/ToolSubject";
import { ToolResult } from "../ToolResult/ToolResult";
import { LervoName } from "../LervoName/LervoName";

export type ToolItem = Extract<ConversationItem, { kind: "tool_activity" }>;

const LERVO_COMMANDS: ReadonlySet<string> = new Set(lervoCommandIds);

/**
 * What the line shows at its end, a failure, lines added and removed, or what the call read, and a
 * key that names it, so a new result crossfades with the old one.
 */
function resultOf(tool: ToolItem["tool"]): { key: string; words: ReactNode } | null {
  if (tool.status === "failed")
    return { key: "failed", words: <FormattedMessage id="conversation.tool.result.failed" /> };
  const counts = tool.detail?.counts;
  if (counts === undefined) return null;
  const added = counts.added ?? 0;
  const removed = counts.removed ?? 0;
  // Only the side that changed shows: a new file shows what it added.
  if (added > 0 || removed > 0)
    return {
      key: `changed ${String(added)} ${String(removed)}`,
      words: (
        <>
          {/* motion: Fixed parts */}
          {added > 0 ? (
            <span className={styles.added}>
              <FormattedMessage id="conversation.tool.added" values={{ count: added }} />
            </span>
          ) : null}
          {/* motion: Fixed parts */}
          {removed > 0 ? (
            <span className={styles.removed}>
              <FormattedMessage id="conversation.tool.removed" values={{ count: removed }} />
            </span>
          ) : null}
        </>
      ),
    };
  const shown = toolCount(counts);
  return shown === undefined
    ? null
    : {
        key: `read ${JSON.stringify(counts)}`,
        words: <FormattedMessage {...shown.message} values={shown.values} />,
      };
}

/**
 * What a closed line says. A Lervo command reads as Lervo's name and what Lervo did, and opens to the exact command
 * it ran. A line that also ran other commands reads the same, and opening it shows them with the
 * rest of the command; a failure is the line's, at its end, since either part may have failed.
 */
export function ToolSummary(props: {
  tool: ToolItem["tool"];
  detail: ToolDetail;
  short: string | undefined;
}) {
  const { tool, detail, short } = props;
  const lervo = detail.lervo;
  if (lervo === undefined)
    return (
      <>
        <span className={shared.name}>{tool.name}</span>
        <ToolSubject subject={detail.subject} short={short} />
        <ToolResult result={resultOf(tool)} />
      </>
    );
  const line = readLervoShellLine(detail.subject.text, LERVO_COMMANDS);
  if (line?.others !== undefined)
    return (
      <>
        <LervoName />
        <LervoSentence lervo={lervo} failed={false} />
        <ToolResult result={resultOf(tool)} />
      </>
    );
  return (
    <>
      <LervoName />
      <LervoSentence lervo={lervo} failed={tool.status === "failed"} typedFlag={line?.typedFlag} />
      <ToolResult
        result={
          tool.status === "failed"
            ? resultOf(tool)
            : lervo.found === undefined
              ? null
              : {
                  key: `found ${String(lervo.found)}`,
                  words: (
                    <FormattedMessage
                      id="conversation.lervo.found"
                      values={{ count: lervo.found }}
                    />
                  ),
                }
        }
      />
    </>
  );
}
