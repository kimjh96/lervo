import type { ToolDetail } from "@lervo/session-host-contract";
import { Fragment } from "react";
import { useScrollFocus } from "@lervo/ui";

import styles from "./ToolPreview.module.css";
import { type ToolHits, SearchHits } from "../SearchHits/SearchHits";
import { OmittedLines } from "../OmittedLines/OmittedLines";

type Preview = NonNullable<ToolDetail["preview"]>;

function lineChange(format: Preview["format"], line: string): string | undefined {
  if (format !== "diff") return undefined;
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "added";
  if (line.startsWith("-")) return "removed";
  return undefined;
}

/**
 * What an opened line shows: the Lervo command it ran, if any, what a search found, and its
 * output or change.
 */
export function ToolPreview(props: {
  command: string | undefined;
  search: { hits: ToolHits; found: number } | undefined;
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
          {omitted && index === preview.omittedAt ? (
            <OmittedLines count={preview.omittedLines} />
          ) : null}
          <div className={styles.line} data-change={lineChange(preview.format, line)}>
            {line.length === 0 ? " " : line}
          </div>
        </Fragment>
      ))}
      {/* motion: Disclosure: tool activity, details */}
      {omitted && preview.omittedAt >= preview.lines.length ? (
        <OmittedLines count={preview.omittedLines} />
      ) : null}
    </div>
  );
}
