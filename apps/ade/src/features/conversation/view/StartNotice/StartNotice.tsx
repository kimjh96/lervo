import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { Presence } from "@lervo/ui";

import { BaseNotice } from "../BaseNotice/BaseNotice";
import { Notice } from "../Notice/Notice";
import { startNoticeMessages } from "../notice-sentences";

/**
 * What new work started without, told after the fact as a Lervo notice beside the base notice:
 * the Product Owner the start card proposed, when Lervo could not hire it (ADR-0646), or claims,
 * when Lervo could not set up the work's coordination (Lervo ADE coordination).
 */
export function StartNotice(props: { without: keyof typeof startNoticeMessages; code: string }) {
  const sentence = startNoticeMessages[props.without];
  return (
    <Notice severity={sentence.severity} role="status">
      <FormattedMessage {...sentence.message} values={{ code: props.code }} />
    </Notice>
  );
}

/** The notices of work that just started, or null when it started as it should. */
export function startNotices(notices: {
  readonly baseNotice: { code: string; upstream: string | null } | null;
  readonly hireFailure: string | null;
  readonly coordinationFailure: string | null;
}): ReactNode {
  const { baseNotice, hireFailure, coordinationFailure } = notices;
  if (baseNotice === null && hireFailure === null && coordinationFailure === null) return null;
  // Each notice fades in with its space as it arrives: the hire failure comes before the
  // workspace starts, and the other two after it.
  return (
    <>
      <Presence>
        {hireFailure === null ? null : <StartNotice without="product_owner" code={hireFailure} />}
      </Presence>
      <Presence>
        {coordinationFailure === null ? null : (
          <StartNotice without="coordination" code={coordinationFailure} />
        )}
      </Presence>
      <Presence>
        {baseNotice === null ? null : (
          <BaseNotice code={baseNotice.code} upstream={baseNotice.upstream} />
        )}
      </Presence>
    </>
  );
}
