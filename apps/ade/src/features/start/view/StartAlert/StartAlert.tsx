import { FormattedMessage, type MessageDescriptor } from "react-intl";
import { InlineAlert, Presence } from "@lervo/ui";

import { ChunkFailure, useViewChunk, VIEW_UNAVAILABLE, viewChunk } from "../../../../chunks";
import { withMessages } from "../../../../i18n/catalog";
import { type NoticeWords, usePartFailure } from "../../../conversation";
import { START_INTERRUPTED } from "../../model/held-start";
import type { StartFailure } from "../../model/store";

// Only a refused start needs these words, so they load as soon as the interface starts instead of
// with the first screen's bundle (ADE performance, "Size").
const refusalsChunk = viewChunk(() =>
  withMessages("start-refusals", () => import("./refusals")).then((module) => module.refusals),
);
void refusalsChunk.load();

/**
 * The words of a failed start. Those that the last run of the app may have left are always here, so
 * they show with the first screen. A refusal says its code also without the part that explains it.
 */
function useFailureWords(error: StartFailure | null): MessageDescriptor {
  const refusals = useViewChunk(refusalsChunk, false);
  if (error?.unconfirmed === true) return { id: "start.error.unconfirmed" };
  if (error?.code === START_INTERRUPTED) return { id: "start.error.start_interrupted" };
  const known = refusals.kind === "loaded" ? refusals.view.get(error?.code ?? "") : undefined;
  return known ?? { id: "start.error.other" };
}

/**
 * The line under the start card: a failed start (`error`), else an attachment notice, else a part an
 * attached image opens in that could not load (`usePartFailure`). A start whose own part could not
 * load is such a part too, and offers the restart that can load it. One replacing another
 * crossfades in place (ADE motion, "Changing in place").
 */
export function StartAlert(props: {
  error: StartFailure | null;
  notice: NoticeWords | null;
  className: string | undefined;
}) {
  const words = useFailureWords(props.error);
  const opening = usePartFailure();
  const startsWithout = props.error?.code === VIEW_UNAVAILABLE;
  const error = startsWithout ? null : props.error;
  const notice = startsWithout ? null : props.notice;
  const partFailure = startsWithout ? VIEW_UNAVAILABLE : opening;
  return (
    <Presence
      dwell={error === null}
      className={props.className}
      contentKey={
        error !== null
          ? `error:${error.code}`
          : notice !== null
            ? "attachments"
            : partFailure !== null
              ? "part"
              : "none"
      }
    >
      {error === null && notice === null && partFailure !== null ? (
        <ChunkFailure code={partFailure} size="meta" place="inline" />
      ) : notice !== null && error === null ? (
        <InlineAlert size="note">
          <FormattedMessage {...notice} />
        </InlineAlert>
      ) : error === null ? null : (
        <InlineAlert size="note">
          <FormattedMessage
            {...words}
            values={{ code: error.code, stage: error.stage ?? "none" }}
          />
        </InlineAlert>
      )}
    </Presence>
  );
}
