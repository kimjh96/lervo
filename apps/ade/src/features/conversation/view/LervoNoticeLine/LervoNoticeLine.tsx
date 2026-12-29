import { type ConversationItem, noticeSentence } from "@lervo/session-host-contract";
import { FormattedMessage, type MessageDescriptor } from "react-intl";

import { ClaimLine, isClaimLine } from "../ClaimLine/ClaimLine";
import { OutgrownCommandLine, outgrownCommandOf } from "../OutgrownCommandLine/OutgrownCommandLine";
import { ExchangeLine, isExchangeLine } from "../ExchangeLine/ExchangeLine";
import { isStartFailedLine } from "../StartFailedLine/start-failed";
import { StartFailedLine } from "../StartFailedLine/StartFailedLine";
import styles from "../message-lines.module.css";
import { UnknownNotice } from "../UnknownNotice/UnknownNotice";
import { Notice } from "../Notice/Notice";
import { noticeSentenceOf } from "../notice-sentences";
import { UNSURE_MESSAGE } from "../../model/notices-over";
import { UnsureMessage } from "../UnsureMessage/UnsureMessage";
import { startedMessages } from "../started-messages";
import { StartedLine } from "../StartedLine/StartedLine";

/**
 * What a conversation's room did (Lervo ADE rooms, "The ADE"): a quiet line without a mark or a
 * source, like a tool line, because it records the agents' coordination rather than speaking.
 */
const roomMessages: Readonly<Record<string, MessageDescriptor>> = {
  room_joined: { id: "room.joined" },
  room_delivery_failed: { id: "room.deliveryFailed" },
  room_rejoin_failed: { id: "room.rejoinFailed" },
  claim_deferred: { id: "room.claimDeferred" },
  // The `Stop` gate's lines for the lead (ADR-0696).
  commitment_unfinished: { id: "room.commitmentUnfinished" },
  commitment_gate_unchecked: { id: "room.commitmentGateUnchecked" },
};

export function LervoNoticeLine({
  item,
}: {
  item: Extract<ConversationItem, { kind: "lervo_notice" }>;
}) {
  if (Object.hasOwn(startedMessages, item.code)) return <StartedLine item={item} />;
  if (isClaimLine(item.code)) return <ClaimLine item={item} />;
  if (isStartFailedLine(item)) return <StartFailedLine item={item} />;
  if (isExchangeLine(item)) return <ExchangeLine item={item} />;
  if (Object.hasOwn(roomMessages, item.code))
    return (
      <p className={styles.roomLine}>
        <FormattedMessage {...roomMessages[item.code]} values={{ ...item.parameters }} />
      </p>
    );
  if (item.code === UNSURE_MESSAGE)
    return (
      <UnsureMessage
        line={item.itemId}
        text={String(item.parameters.text ?? "")}
        message={typeof item.parameters.message === "string" ? item.parameters.message : undefined}
      />
    );
  const outgrown = outgrownCommandOf(item);
  if (outgrown !== null) return <OutgrownCommandLine code={item.code} command={outgrown} />;
  const sentence = noticeSentenceOf(item);
  if (sentence === undefined)
    return (
      <UnknownNotice
        line={item.itemId}
        code={item.code}
        sentence={noticeSentence(item.parameters)}
      />
    );
  return (
    <Notice severity={sentence.severity}>
      <FormattedMessage {...sentence.message} values={{ ...item.parameters }} />
    </Notice>
  );
}
