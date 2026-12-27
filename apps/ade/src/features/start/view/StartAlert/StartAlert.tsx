import { FormattedMessage, type MessageDescriptor } from "react-intl";
import { InlineAlert, Presence } from "@lervo/ui";

import { ChunkFailure } from "../../../../chunks";
import {
  attachmentNoticeValues,
  JOIN_IMAGES_UNSUPPORTED,
  usePartFailure,
} from "../../../conversation";
import type { StartFailure } from "../../model/store";

/** The text of each start failure the interface explains; other codes show with their code. */
const errorMessages: Readonly<Record<string, MessageDescriptor>> = {
  application_unavailable: { id: "start.error.application_unavailable" },
  conversation_mode_unsupported: { id: "start.error.conversation_mode_unsupported" },
  [JOIN_IMAGES_UNSUPPORTED]: { id: "start.error.join_images_unsupported" },
  provider_cli_unavailable: { id: "start.error.provider_cli_unavailable" },
  session_host_unavailable: { id: "start.error.session_host_unavailable" },
  workspace_start_failed: { id: "start.error.workspace_start_failed" },
};

/**
 * The line under the start card: a failed start (`error`), else an attachment notice, else a part an
 * attached image opens in that could not load (`usePartFailure`). One replacing another crossfades
 * in place (ADE motion, "Changing in place").
 */
export function StartAlert(props: {
  error: StartFailure | null;
  notice: MessageDescriptor | null;
  className: string | undefined;
}) {
  const partFailure = usePartFailure();
  const { error, notice } = props;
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
          <FormattedMessage {...notice} values={attachmentNoticeValues} />
        </InlineAlert>
      ) : error === null ? null : (
        <InlineAlert size="note">
          <FormattedMessage
            {...(Object.hasOwn(errorMessages, error.code)
              ? errorMessages[error.code]
              : { id: "start.error.other" })}
            values={{ code: error.code, stage: error.stage ?? "none" }}
          />
        </InlineAlert>
      )}
    </Presence>
  );
}
