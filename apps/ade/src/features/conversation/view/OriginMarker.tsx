import type { ConversationItem } from "@lervo/session-host-contract";
import { type CSSProperties, type RefObject, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FormattedMessage, type IntlShape, useIntl } from "react-intl";

import { useDismiss } from "../../../ui/dismiss";
import { useFocusReturn } from "../../../ui/focus-return";
import { ArrowDownIcon, ArrowUpIcon, ArrowUpRightIcon } from "../../../ui/icons";
import { usePopoverPlace } from "../../../ui/popover-place";
import { Presence } from "../../../ui/Presence";
import { useWorkspaceStore } from "../../workspaces";
import styles from "./OriginMarker.module.css";

type Origin = NonNullable<Extract<ConversationItem, { kind: "peer_message" }>["origin"]>;

/**
 * The arrow for the way a message moved in the conversation tree: up from a sub-conversation into
 * its parent, down from a parent into its sub-conversation, and away from any other conversation.
 */
const ARROWS = { sub: ArrowUpIcon, parent: ArrowDownIcon, other: ArrowUpRightIcon } as const;

/** When the message was sent: "Today, 14:02" on the day it was sent, its date and time after. */
function sentAt(intl: IntlShape, at: number): string {
  const time = intl.formatTime(at, { hour: "numeric", minute: "2-digit" });
  const sameDay = new Date(at).toDateString() === new Date().toDateString();
  return sameDay
    ? intl.formatMessage({ id: "conversation.origin.today" }, { time })
    : intl.formatMessage(
        { id: "conversation.origin.onDay" },
        { date: intl.formatDate(at, { month: "short", day: "numeric" }), time },
      );
}

/**
 * Where a message from elsewhere came from, at the end of its sender's speaker line (ADE design
 * patterns, "Messages from elsewhere"): one quiet arrow and no words, since knowing that it came
 * from elsewhere is enough until the person asks. Pressing it, or Return or Space on it, opens a
 * glass popover under it with the conversation's title, which opens that conversation, where the
 * message ran, and when it was sent. Escape, a press outside, or the focus leaving closes it, and
 * the focus returns to the marker. Its accessible name says the same in one sentence.
 */
export function OriginMarker(props: { origin: Origin; sentAtMs: number }) {
  const { origin } = props;
  const known = useWorkspaceStore((store) =>
    store.workspaces.find((workspace) => workspace.workspaceId === origin.workspaceId),
  );
  const select = useWorkspaceStore((store) => store.select);
  return (
    <OriginMarkerView
      relation={origin.relation}
      title={known === undefined ? null : (known.title ?? known.branch)}
      sentAtMs={props.sentAtMs}
      onOpen={() => select(origin.workspaceId)}
    />
  );
}

/**
 * The marker and its popover for an origin the list names by `title`, or null for a conversation
 * the list no longer holds; `onOpen` opens it.
 */
export function OriginMarkerView(props: {
  relation: Origin["relation"];
  title: string | null;
  sentAtMs: number;
  onOpen: () => void;
}) {
  const intl = useIntl();
  const { title } = props;
  const shownTitle = title ?? intl.formatMessage({ id: "room.closedConversation" });
  const place = intl.formatMessage({ id: "conversation.origin.thisMac" });
  const when = sentAt(intl, props.sentAtMs);
  const relation =
    props.relation === "sub" || props.relation === "parent" ? props.relation : "other";
  const Arrow = ARROWS[relation];

  const marker = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const { hang, at, place: placeRef } = usePopoverPlace(open, popover);
  const close = () => setOpen(false);
  useDismiss([marker, popover], open, close);
  // The popover hangs where the marker was; once the conversation scrolls, the marker is elsewhere.
  useEffect(() => {
    if (!open) return;
    const onScroll = () => setOpen(false);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", onScroll, { capture: true });
  }, [open]);
  const toggle = () => {
    if (open) return close();
    if (marker.current === null) return;
    hang(marker.current);
    setOpen(true);
  };
  return (
    <>
      <button
        ref={marker}
        type="button"
        className={styles.marker}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={intl.formatMessage(
          { id: "conversation.origin.label" },
          { relation, title: shownTitle, place, when },
        )}
        onClick={toggle}
      >
        <Arrow size="sm" />
      </button>
      {/* motion: Overlays: command palette, menus, popovers */}
      {at === null
        ? null
        : createPortal(
            <div
              ref={placeRef}
              className={styles.place}
              style={{ top: at.top, left: at.left } as CSSProperties}
            >
              <Presence arrival="rise">
                {open ? (
                  <OriginPopover
                    ref={popover}
                    id={id}
                    marker={marker}
                    onLeave={close}
                    rows={{
                      title,
                      shownTitle,
                      place,
                      when,
                      open: props.onOpen,
                    }}
                  />
                ) : null}
              </Presence>
            </div>,
            document.body,
          )}
    </>
  );
}

/**
 * The popover's words: the conversation, which its title opens, where the message ran, and when it
 * was sent. It takes the focus as it opens and gives it back to the marker as it closes
 * (`useFocusReturn`); the focus leaving it for anything but the marker closes it.
 */
function OriginPopover(props: {
  ref: RefObject<HTMLDivElement | null>;
  id: string;
  marker: RefObject<HTMLButtonElement | null>;
  onLeave: () => void;
  rows: {
    title: string | null;
    shownTitle: string;
    place: string;
    when: string;
    open: () => void;
  };
}) {
  const intl = useIntl();
  const { ref, rows } = props;
  useFocusReturn(ref);
  useEffect(() => ref.current?.focus(), [ref]);
  return (
    <div
      ref={ref}
      id={props.id}
      role="dialog"
      tabIndex={-1}
      aria-label={intl.formatMessage({ id: "conversation.origin.title" })}
      className={styles.popover}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        if (next !== null && !event.currentTarget.contains(next) && next !== props.marker.current)
          props.onLeave();
      }}
    >
      <dl className={styles.rows}>
        <dt>
          <FormattedMessage id="conversation.origin.conversation" />
        </dt>
        <dd>
          {/* motion: Fixed parts */}
          {rows.title === null ? (
            rows.shownTitle
          ) : (
            <button type="button" className={styles.link} onClick={rows.open}>
              {rows.title}
            </button>
          )}
        </dd>
        <dt>
          <FormattedMessage id="conversation.origin.ranOn" />
        </dt>
        <dd>{rows.place}</dd>
        <dt>
          <FormattedMessage id="conversation.origin.sent" />
        </dt>
        <dd>{rows.when}</dd>
      </dl>
    </div>
  );
}
