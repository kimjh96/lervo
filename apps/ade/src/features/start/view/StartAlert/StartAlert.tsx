import { FormattedMessage, type MessageDescriptor } from "react-intl";
import { InlineAlert, Presence } from "@lervo/ui";

import { ChunkFailure, VIEW_UNAVAILABLE } from "../../../../chunks";
import { JOIN_IMAGES_UNSUPPORTED, type NoticeWords, usePartFailure } from "../../../conversation";
import { START_INTERRUPTED } from "../../model/held-start";
import type { StartFailure } from "../../model/store";

/** The text of each start failure the interface explains; other codes show with their code. */
const errorMessages: Readonly<Record<string, MessageDescriptor>> = {
  application_unavailable: { id: "start.error.application_unavailable" },
  conversation_mode_unsupported: { id: "start.error.conversation_mode_unsupported" },
  [JOIN_IMAGES_UNSUPPORTED]: { id: "start.error.join_images_unsupported" },
  provider_cli_unavailable: { id: "start.error.provider_cli_unavailable" },
  session_host_unavailable: { id: "start.error.session_host_unavailable" },
  [START_INTERRUPTED]: { id: "start.error.start_interrupted" },
  workspace_start_failed: { id: "start.error.workspace_start_failed" },
};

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
            {...(error.unconfirmed === true
              ? { id: "start.error.unconfirmed" }
              : Object.hasOwn(errorMessages, error.code)
                ? errorMessages[error.code]
                : { id: "start.error.other" })}
            values={{ code: error.code, stage: error.stage ?? "none" }}
          />
        </InlineAlert>
      )}
    </Presence>
  );
}
