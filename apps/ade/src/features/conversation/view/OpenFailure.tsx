import { FormattedMessage, type MessageDescriptor } from "react-intl";

import type { OpenFailed } from "../model/open-failure";

/** Why the conversation could not open, by code; any other code shows as itself. */
const unavailable: MessageDescriptor = { id: "conversation.unavailable" };
const failureMessages: Readonly<Record<string, MessageDescriptor>> = {
  session_held_elsewhere: { id: "conversation.heldElsewhere" },
};

/**
 * Says what Lervo could not do, with its code: open the conversation, or reconnect one whose rows
 * already show and may miss newer messages; and what to do when the code says.
 */
export function OpenFailure(props: { failure: OpenFailed }) {
  const { code, process, step } = props.failure;
  return (
    <FormattedMessage
      {...(failureMessages[code] ?? unavailable)}
      values={{ code, process: process ?? "none", step }}
    />
  );
}
