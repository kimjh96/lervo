import type { ConversationItem } from "@lervo/session-host-contract";
import { FormattedMessage } from "react-intl";

import styles from "./renderers.module.css";

type Notice = Extract<ConversationItem, { kind: "lervo_notice" }>;
type Parameters = Notice["parameters"];

/**
 * The room lines of the agents' exchange: a stopped loop, the messages held, those not saved yet,
 * and the resume.
 */
const EXCHANGE_CODES = new Set([
  "room_paused",
  "room_exchange_held",
  "room_exchange_unsaved",
  "room_exchange_resumed",
]);

/** Whether the item is a room line of the agents' exchange (Lervo ADE rooms, "Bounds"). */
export function isExchangeLine(item: Notice): boolean {
  return EXCHANGE_CODES.has(item.code);
}

/** A count the core sent, or 0 when it sent none, so a plural never reads a missing value. */
function count(value: Parameters[string] | undefined): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

const named = (value: Parameters[string] | undefined): string => String(value ?? "");

/**
 * The stopped loop: who looped, how long, the messages it holds, and who decides. A core from
 * before loops sends only `turns` and `limit`, which reads as agents that stopped.
 */
function PausedText({ parameters }: { parameters: Parameters }) {
  const values = {
    reason: named(parameters.reason),
    agents: named(parameters.agents),
    turns: count(parameters.turns),
    limit: count(parameters.limit),
    waiting: count(parameters.waiting),
    decider: named(parameters.decider),
  };
  return <FormattedMessage id="room.paused" values={values} />;
}

/** The messages held, and until when: the exchange budget frees up, or the loop resumes. */
function HeldText({ parameters }: { parameters: Parameters }) {
  const values = { waiting: count(parameters.waiting), reason: named(parameters.reason) };
  return <FormattedMessage id="room.exchangeHeld" values={values} />;
}

/** The messages held that the core could not write down, so a core that stops loses them. */
function UnsavedText({ parameters }: { parameters: Parameters }) {
  const values = { waiting: count(parameters.waiting) };
  return <FormattedMessage id="room.exchangeUnsaved" values={values} />;
}

/** Who resumed the exchange, and the messages it released. */
function ResumedText({ parameters }: { parameters: Parameters }) {
  const values = { by: named(parameters.by), released: count(parameters.released) };
  return <FormattedMessage id="room.exchangeResumed" values={values} />;
}

/**
 * A room line of the agents' exchange (Lervo ADE rooms, "Bounds"): quiet, like a joined agent's,
 * because it records the agents' coordination rather than speaking.
 */
export function ExchangeLine({ item }: { item: Notice }) {
  const { parameters } = item;
  return (
    <p className={styles.roomLine}>
      {item.code === "room_paused" ? (
        <PausedText parameters={parameters} />
      ) : item.code === "room_exchange_held" ? (
        <HeldText parameters={parameters} />
      ) : item.code === "room_exchange_unsaved" ? (
        <UnsavedText parameters={parameters} />
      ) : (
        <ResumedText parameters={parameters} />
      )}
    </p>
  );
}
