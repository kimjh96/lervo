import type { ToolDetail } from "@lervo/session-host-contract";
import { FormattedMessage } from "react-intl";
import { Disclosure, DisclosureCaret, Presence } from "@lervo/ui";

import { rowOf } from "../../model/row-names";
import { commandSummary } from "./command-summary";
import { toolMessages } from "../messages";
import shared from "../tool-lines.module.css";
import styles from "./ToolLine.module.css";
import { useToolLine } from "../ToolLinesProvider";
import { type ToolItem, ToolSummary } from "../ToolSummary";
import { ToolSummaryRow } from "../ToolSummaryRow";
import { ToolPreview } from "../ToolPreview";

/**
 * The command a closed line names in place of the whole command, or undefined when the line
 * shows its subject as it is.
 */
function shortCommand(subject: ToolDetail["subject"]): string | undefined {
  if (subject.kind !== "command") return undefined;
  const short = commandSummary(subject.text);
  return short === null || short === subject.text ? undefined : short;
}

/**
 * One tool call as a quiet line: the tool, what it acted on, and its result. A shell command shows
 * as its program and subcommand, and opens to the whole command. A call with output or a change
 * opens to its preview, under the line. Opening and closing move the details' space with their
 * fade (ADE motion, "Disclosure"). A line without detail, such as one stored before details
 * existed or a call whose input names nothing, shows the tool and its status, aligned with the
 * others. `ToolLinesProvider` keeps which lines are open.
 */
export function ToolLine({ item }: { item: ToolItem }) {
  const [opened, toggle] = useToolLine(rowOf(item));
  const { tool } = item;
  const detail = tool.detail;
  const lervo = detail?.lervo;
  // A shell command the line names in short opens to the whole command.
  const short = detail === undefined ? undefined : shortCommand(detail.subject);
  const shortened = short !== undefined;
  const opens =
    detail !== undefined && (detail.preview !== undefined || lervo !== undefined || shortened);
  return (
    <div className={styles.tool}>
      <Disclosure
        open={opened && opens}
        line={
          <ToolSummaryRow opens={opens} opened={opened} toggle={toggle}>
            {/* A call with nothing to show lines up with the others: the caret's place, then its
            name. A call that gains details as it finishes fades its caret in. */}
            <span className={styles.caret}>
              <Presence as="span" enterOnMount={false}>
                {opens ? <DisclosureCaret /> : null}
              </Presence>
            </span>
            {/* What the line says changes in place as the call runs, repeats, finishes, or gains its
            detail: the old words leave, then the new arrive, and the width moves between them
            (ADE motion, "Changing in place", rules 3 and 4). Loaded history shows at once. */}
            <Presence
              as="span"
              enterOnMount={false}
              className={styles.place}
              contentKey={detail === undefined ? `${tool.status} ${tool.calls}` : "detail"}
            >
              {detail === undefined ? (
                <span className={styles.bare} data-status={tool.status}>
                  <FormattedMessage
                    {...toolMessages[tool.status]}
                    values={{
                      name: <span className={shared.name}>{tool.name}</span>,
                      calls: tool.calls,
                    }}
                  />
                </span>
              ) : (
                <ToolSummary tool={tool} detail={detail} short={short} />
              )}
            </Presence>
          </ToolSummaryRow>
        }
      >
        {/* motion: Fixed parts */}
        {opens ? (
          <ToolPreview
            command={lervo === undefined && !shortened ? undefined : detail.subject.text}
            search={
              lervo?.hits === undefined
                ? undefined
                : { hits: lervo.hits, found: lervo.found ?? lervo.hits.length }
            }
            preview={detail.preview}
          />
        ) : null}
      </Disclosure>
    </div>
  );
}
