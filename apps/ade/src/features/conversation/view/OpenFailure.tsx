import { FormattedMessage, type MessageDescriptor } from "react-intl";

/** Why the conversation could not open, by code; any other code shows as itself. */
const unavailable: MessageDescriptor = { id: "conversation.unavailable" };
const failureMessages: Readonly<Record<string, MessageDescriptor>> = {
  session_held_elsewhere: { id: "conversation.heldElsewhere" },
};

/** Says why the conversation could not open, and what to do when the code says. */
export function OpenFailure(props: { code: string; process?: string | null }) {
  return (
    <FormattedMessage
      {...(failureMessages[props.code] ?? unavailable)}
      values={{ code: props.code, process: props.process ?? "none" }}
    />
  );
}
