import type { ToolDetail } from "@lervo/session-host-contract";
import { FormattedMessage } from "react-intl";
import { MiddleTruncate } from "@lervo/ui";

import shared from "../tool-lines.module.css";
import styles from "./SearchHits.module.css";

export type ToolHits = NonNullable<NonNullable<ToolDetail["lervo"]>["hits"]>;

/** What a Lervo search found, in rank order: each document's title and path, and stale ones. */
export function SearchHits(props: { hits: ToolHits; found: number }) {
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
        <li className={shared.omitted}>
          <FormattedMessage id="conversation.lervo.more" values={{ count: more }} />
        </li>
      ) : null}
    </ol>
  );
}
