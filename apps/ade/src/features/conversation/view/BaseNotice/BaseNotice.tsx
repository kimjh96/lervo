import { FormattedMessage } from "react-intl";

import { Notice } from "../Notice/Notice";
import { baseNoticeMessages } from "../notice-sentences";
import { UnknownNotice } from "../UnknownNotice/UnknownNotice";

/**
 * What the work just started without, told after the fact (Lervo ADE sessions, "The workspace's
 * base"): a Lervo notice, like those in the conversation, such as the upstream it could not fetch.
 * The core's notices are an open set, so an unknown one shows `UnknownNotice`'s plain sentence.
 */
export function BaseNotice(props: { code: string; upstream: string | null }) {
  const sentence = Object.hasOwn(baseNoticeMessages, props.code)
    ? baseNoticeMessages[props.code]
    : undefined;
  if (sentence === undefined)
    return (
      <div role="status">
        <UnknownNotice line="workspace_base" code={props.code} base />
      </div>
    );
  return (
    <Notice severity={sentence.severity} role="status">
      <FormattedMessage
        {...sentence.message}
        values={{ upstream: props.upstream ?? "the upstream" }}
      />
    </Notice>
  );
}
