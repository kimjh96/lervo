import {
  type ConversationItem,
  lervoCommandIds,
  readLervoShellLine,
  type ToolDetail,
} from "@lervo/session-host-contract";
import { Fragment, type KeyboardEvent, type ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { DisclosureCaret, MiddleTruncate, Presence, useScrollFocus } from "@lervo/ui";

import { commandSummary } from "./command-summary";
import { LervoSentence } from "../LervoSentence/LervoSentence";
import { toolMessages } from "../messages";
import { toolCount } from "./tool-count";
import styles from "./ToolLine.module.css";
import { useToolLine } from "../ToolLinesProvider/ToolLinesProvider";

type ToolItem = Extract<ConversationItem, { kind: "tool_activity" }>;
type Preview = NonNullable<ToolDetail["preview"]>;

const LERVO_COMMANDS: ReadonlySet<string> = new Set(lervoCommandIds);

/** Subjects shown in the mono face, and those shown in quotes. */
const MONO = new Set(["path", "command", "pattern", "url"]);
const QUOTED = new Set(["pattern", "query"]);

/**
 * The command a closed line names in place of the whole command, or undefined when the line
 * shows its subject as it is.
 */
function shortCommand(subject: ToolDetail["subject"]): string | undefined {
  if (subject.kind !== "command") return undefined;
  const short = commandSummary(subject.text);
  return short === null || short === subject.text ? undefined : short;
}

function Subject(props: { subject: ToolDetail["subject"]; short: string | undefined }) {
  const { subject, short } = props;
  const quoted = QUOTED.has(subject.kind);
  return (
    <span className={styles.subject} data-mono={MONO.has(subject.kind) ? "true" : undefined}>
      {/* A path truncates in the middle, so the file's own name stays whole. */}
      {/* motion: Fixed parts */}
      {subject.kind === "path" ? (
        <MiddleTruncate text={subject.text} />
      ) : quoted ? (
        `"${subject.text}"`
      ) : (
        (short ?? subject.text)
      )}
    </span>
  );
}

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
 * The line's end, where its result shows. A running call that finishes fades its result in and
 * opens its width, and a result that changes crossfades in place; a line that mounts with its
 * result, as in loaded history, shows it at once (ADE motion, "Changing in place", principle 8).
 */
function ResultPlace(props: { result: { key: string; words: ReactNode } | null }) {
  const { result } = props;
  return (
    <Presence
      as="span"
      className={styles.resultPlace}
      enterOnMount={false}
      contentKey={result?.key ?? "none"}
    >
      {result === null ? null : (
        <span
          className={styles.result}
          data-status={result.key === "failed" ? "failed" : undefined}
        >
          {result.words}
        </span>
      )}
    </Presence>
  );
}

function lineChange(format: Preview["format"], line: string): string | undefined {
  if (format !== "diff") return undefined;
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "added";
  if (line.startsWith("-")) return "removed";
  return undefined;
}

function Omitted({ count }: { count: number }) {
  return (
    <div className={styles.omitted}>
      <FormattedMessage id="conversation.tool.omitted" values={{ count }} />
    </div>
  );
}

type Hits = NonNullable<NonNullable<ToolDetail["lervo"]>["hits"]>;

/** What a Lervo search found, in rank order: each document's title and path, and stale ones. */
function SearchHits(props: { hits: Hits; found: number }) {
  const more = props.found - props.hits.length;
  return (
    <ol className={styles.hits}>
      {props.hits.map((hit) => (
        <li key={hit.path} className={styles.hit}>
          <span className={styles.hitTitle}>
            {hit.title}
            {/* motion: Disclosure: tool activity, details */}
            {hit.freshness === "stale" ? (
              <span className={styles.stale}>
                <FormattedMessage id="conversation.lervo.stale" />
              </span>
            ) : null}
          </span>
          <MiddleTruncate text={hit.path} className={styles.hitPath} />
        </li>
      ))}
      {/* motion: Disclosure: tool activity, details */}
      {more > 0 ? (
        <li className={styles.omitted}>
          <FormattedMessage id="conversation.lervo.more" values={{ count: more }} />
        </li>
      ) : null}
    </ol>
  );
}

/**
 * What an opened line shows: the Lervo command it ran, if any, what a search found, and its
 * output or change.
 */
function PreviewLines(props: {
  command: string | undefined;
  search: { hits: Hits; found: number } | undefined;
  preview: Preview | undefined;
}) {
  const preview = props.preview ?? { format: "output", lines: [], omittedLines: 0, omittedAt: 0 };
  const omitted = preview.omittedLines > 0;
  const scrolls = useScrollFocus<HTMLDivElement>();
  return (
    <div ref={scrolls} className={styles.preview}>
      {/* motion: Disclosure: tool activity, details */}
      {props.command === undefined ? null : (
        <div className={styles.commandLine}>{props.command}</div>
      )}
      {/* motion: Disclosure: tool activity, details */}
      {props.search === undefined ? null : <SearchHits {...props.search} />}
      {preview.lines.map((line, index) => (
        // Lines have no identity beyond their order within one immutable item.
        <Fragment key={index}>
          {/* motion: Disclosure: tool activity, details */}
          {omitted && index === preview.omittedAt ? <Omitted count={preview.omittedLines} /> : null}
          <div className={styles.line} data-change={lineChange(preview.format, line)}>
            {line.length === 0 ? " " : line}
          </div>
        </Fragment>
      ))}
      {/* motion: Disclosure: tool activity, details */}
      {omitted && preview.omittedAt >= preview.lines.length ? (
        <Omitted count={preview.omittedLines} />
      ) : null}
    </div>
  );
}

/**
 * A Lervo command's name: "Lervo", in the column every tool's name takes, so its line reads as a
 * tool line and its sentence starts where every subject does (ADE design patterns, "One tool-line
 * shape").
 */
function LervoName() {
  return (
    <span className={styles.name}>
      <FormattedMessage id="app.name" />
    </span>
  );
}

/**
 * What a closed line says. A Lervo command reads as Lervo's name and what Lervo did, and opens to the exact command
 * it ran. A line that also ran other commands reads the same, and opening it shows them with the
 * rest of the command; a failure is the line's, at its end, since either part may have failed.
 */
function Summary(props: { tool: ToolItem["tool"]; detail: ToolDetail; short: string | undefined }) {
  const { tool, detail, short } = props;
  const lervo = detail.lervo;
  if (lervo === undefined)
    return (
      <>
        <span className={styles.name}>{tool.name}</span>
        <Subject subject={detail.subject} short={short} />
        <ResultPlace result={resultOf(tool)} />
      </>
    );
  const line = readLervoShellLine(detail.subject.text, LERVO_COMMANDS);
  if (line?.others !== undefined)
    return (
      <>
        <LervoName />
        <LervoSentence lervo={lervo} failed={false} />
        <ResultPlace result={resultOf(tool)} />
      </>
    );
  return (
    <>
      <LervoName />
      <LervoSentence lervo={lervo} failed={tool.status === "failed"} typedFlag={line?.typedFlag} />
      <ResultPlace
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

/**
 * One tool call as a quiet line: the tool, what it acted on, and its result. A shell command shows
 * as its program and subcommand, and opens to the whole command. A call with output or a change
 * opens to its preview, under the line. Opening and closing move the details' space with their
 * fade (ADE motion, "Disclosure"). A line without detail, such as one stored before details
 * existed or a call whose input names nothing, shows the tool and its status, aligned with the
 * others. `ToolLinesProvider` keeps which lines are open.
 */
export function ToolLine({ item }: { item: ToolItem }) {
  const [opened, toggle] = useToolLine(item.itemId);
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
      <SummaryRow opens={opens} opened={opened} toggle={toggle}>
        {/* A call with nothing to show lines up with the others: the caret's place, then its
            name. A call that gains details as it finishes fades its caret in. */}
        <span className={styles.caret}>
          <Presence as="span" enterOnMount={false}>
            {opens ? <DisclosureCaret open={opened} turn="end-down" /> : null}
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
                  name: <span className={styles.name}>{tool.name}</span>,
                  calls: tool.calls,
                }}
              />
            </span>
          ) : (
            <Summary tool={tool} detail={detail} short={short} />
          )}
        </Presence>
      </SummaryRow>
      {/* Opened details open their space under the line and fade in; closed ones fade out and close
          it, so the line stays where it was pressed. Details open in loaded history show at once
          (ADE motion, "Disclosure"; pli_2ca6971b). */}
      <Presence dwell={false} enterOnMount={false}>
        {opened && opens ? (
          <PreviewLines
            command={lervo === undefined && !shortened ? undefined : detail.subject.text}
            search={
              lervo?.hits === undefined
                ? undefined
                : { hits: lervo.hits, found: lervo.found ?? lervo.hits.length }
            }
            preview={detail.preview}
          />
        ) : null}
      </Presence>
    </div>
  );
}

/**
 * The line's summary row: one element whether or not the line opens, so a running call that
 * finishes and gains details keeps its row, and only its caret and result fade in (ADE motion,
 * "Changing in place"). A row that opens is a button to the keyboard and assistive technology.
 */
function SummaryRow(props: {
  opens: boolean;
  opened: boolean;
  toggle: () => void;
  children: ReactNode;
}) {
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    props.toggle();
  };
  return props.opens ? (
    <div
      className={styles.summary}
      role="button"
      tabIndex={0}
      aria-expanded={props.opened}
      onClick={props.toggle}
      onKeyDown={keys}
    >
      {props.children}
    </div>
  ) : (
    <div className={styles.summary}>{props.children}</div>
  );
}
