import { FormattedMessage } from "react-intl";
import { InlineAlert, TextButton } from "@lervo/ui";

import styles from "./ChunkFailure.module.css";
import type { ViewChunk } from "./view-chunk";

/**
 * Where a view loaded as its own chunk opens, why it could not load, by its code, and "Try again".
 * Its messages are the start screen's, since the view's own did not load. The chunk keeps no failed
 * import, so trying again can succeed.
 */
export function ChunkFailure(props: {
  chunk: ViewChunk<unknown>;
  code: string;
  size: "meta" | "caption";
  /** `content` stands in the main area's content column, where the view would; `inline` stands in
   * the line its owner places it in. */
  place: "content" | "inline";
}) {
  return (
    <div className={styles.line} data-place={props.place}>
      <InlineAlert size={props.size}>
        <FormattedMessage id="chunk.failed" values={{ code: props.code }} />
      </InlineAlert>
      {/* motion: Fixed parts */}
      <TextButton tone="link" onClick={() => void props.chunk.load()}>
        <FormattedMessage id="chunk.retry" />
      </TextButton>
    </div>
  );
}
