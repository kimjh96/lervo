import { FormattedMessage } from "react-intl";

import styles from "../message-lines.module.css";
import type { ExchangeNotice } from "../exchange-values";
import { PausedText } from "../PausedText/PausedText";
import { HeldText } from "../HeldText/HeldText";
import { ResumedText } from "../ResumedText/ResumedText";

/**
 * The room lines of the agents' exchange: a stopped loop, the messages held, a save that
 * failed, and the resume.
 */
const EXCHANGE_CODES = new Set([
  "room_paused",
  "room_exchange_held",
  "room_exchange_unsaved",
  "room_exchange_resumed",
]);

/** Whether the item is a room line of the agents' exchange (Lervo ADE rooms, "Bounds"). */
export function isExchangeLine(item: ExchangeNotice): boolean {
  return EXCHANGE_CODES.has(item.code);
}

/**
 * A room line of the agents' exchange (Lervo ADE rooms, "Bounds"): quiet, like a joined agent's,
 * because it records the agents' coordination rather than speaking.
 */
export function ExchangeLine({ item }: { item: ExchangeNotice }) {
  const { parameters } = item;
  return (
    <p className={styles.roomLine}>
      {item.code === "room_paused" ? (
        <PausedText parameters={parameters} />
      ) : item.code === "room_exchange_held" ? (
        <HeldText parameters={parameters} />
      ) : item.code === "room_exchange_unsaved" ? (
        <FormattedMessage id="room.exchangeUnsaved" />
      ) : (
        <ResumedText parameters={parameters} />
      )}
    </p>
  );
}
