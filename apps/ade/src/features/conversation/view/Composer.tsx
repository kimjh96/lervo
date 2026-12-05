import { useEffect, useRef, useState } from "react";
import { FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";

import {
  type Drafts,
  failureCode,
  type PreparedImage,
  RequestFailure,
  useDrafts,
  useFiles,
} from "../../../ports";
import { IconButton } from "../../../ui/IconButton";
import { AttachmentTray } from "../../../ui/AttachmentTray";
import { ArrowUpIcon, StopIcon } from "../../../ui/icons";
import { InlineAlert } from "../../../ui/InlineAlert";
import { InputCard, InputField } from "../../../ui/InputCard";
import { Presence } from "../../../ui/Presence";
import { MentionText } from "../../agents";
import styles from "./Composer.module.css";
import { withAttachedFiles } from "../model/files";
import { attachmentNoticeValues, useAttachments } from "./attachments";
import { useOpenImages } from "./ConversationImages";
import { useDraft } from "./draft";
import { type CommandFailure, FailureLine } from "./FailureLine";
import { useFileDrop } from "./file-drop";
import type { Mentionable } from "../model/mentionables";
import { useRoomStore } from "../model/room-store";
import {
  type MessageNumbering,
  numberReply,
  type ReplyOutcome,
  ReplySending,
} from "../model/reply-sending";
import { useMentions } from "./mentions";

/** Lines the input grows to before it scrolls. */
const MAX_LINES = 8;

/** Lines the field shows while the person writes, before its text needs more. */
const OPEN_LINES = 3;

/**
 * The reply card (composer mockup v4 B, without its attach button). At rest, with nothing typed or
 * attached and the focus elsewhere, it is one line: its placeholder alone. Focused or holding text,
 * it opens to three lines with its button alone on a line below. Enter sends; Shift+Enter starts a
 * new line; composition is respected. The input grows with its text, keeps it as a draft under
 * `draftKey`, and a failed send puts the text back. While the agent's turn can be stopped, the
 * empty card's button stops it and Escape does too; typed text turns the button back into send, so
 * a reply can still go. Pasted images wait as thumbnails above the field and go with the next
 * reply, which may be images alone (image mockup, "1"). Other files, pasted or dropped anywhere on
 * the window, wait as chips beside them and go as their paths at the end of the text (file mockup,
 * "A"). What waits takes its own line above the field, at rest too, where send shows at the end of
 * the field's one line, since what waits can go alone.
 */
/** What the reply card takes. */
interface ComposerProps {
  onSend: (
    text: string,
    images: readonly PreparedImage[],
    numbering?: MessageNumbering,
  ) => Promise<void>;
  /** What became of a reply the card held when the app ended, by its number. */
  onCheck?: ((messageId: string) => Promise<ReplyOutcome>) | undefined;
  /** Stops the agent's running turn, while it can be stopped. */
  onStop?: (() => Promise<void>) | undefined;
  draftKey?: string | undefined;
  /** Shown in place of the placeholder while replies cannot be sent yet. */
  waiting?: string | undefined;
  /** Whether the session host and the core carry images in a reply. */
  acceptsImages?: boolean | undefined;
  /** The agents `@` offers: the conversation's, then the rest of the team (Lervo ADE rooms). */
  mentionables?: readonly Mentionable[] | undefined;
  /**
   * Hears whether the card holds text, so the question card above it gives its accent to the
   * send that can go now (composer mockup v5).
   */
  onWriting?: ((writing: boolean) => void) | undefined;
}

export function Composer(props: ComposerProps) {
  const intl = useIntl();
  const open = useOpenImages();
  const [text, setText] = useDraft(props.draftKey);
  const writing = text.trim() !== "";
  const { onWriting } = props;
  useEffect(() => onWriting?.(writing), [onWriting, writing]);
  const field = useRef<HTMLTextAreaElement>(null);
  const mentions = useMentions({
    text,
    setText,
    field,
    mentionables: props.mentionables ?? [],
  });
  const [failure, setFailure] = useState<ReplyFailure | null>(null);
  const { busy, replies, keepNumber } = useReplies({
    draftKey: props.draftKey,
    onCheck: props.onCheck,
    setText,
    setFailure,
  });
  // A reply whose mentions the core could not route went to the lead only, and says so.
  const unrouted = useRoomStore((store) => store.unrouted);
  const alert =
    failure ?? (unrouted === null ? null : { id: "conversation.route.failed", code: unrouted });
  const files = useFiles();
  const attachments = useAttachments({
    acceptsImages: props.acceptsImages === true,
    resetKey: props.draftKey,
  });
  const dragging = useFileDrop(attachments.drop);
  const { onStop } = props;
  const stop =
    onStop === undefined
      ? undefined
      : () => {
          setFailure(null);
          onStop().catch((error: unknown) => {
            setFailure(commandFailure({ id: "conversation.stop.failed" }, error));
          });
        };
  const empty = text.trim().length === 0 && !attachments.holds;
  // The words on their way stay in the card, so Stop shows for them as for an empty card.
  const stops = stop !== undefined && (empty || busy) && !attachments.preparing;
  const send = () => {
    const value = text.trim();
    if (empty || attachments.preparing || replies.sending) return;
    const sending = attachments.take();
    setFailure(null);
    attachments.clearNotice();
    const message = withAttachedFiles(
      value,
      sending.files.map((file) => file.path),
    );
    // The number goes beside the draft before anything is sent, so an app that ends at once still
    // asks after it when it starts again. Only a session host that answers `message.check` takes it.
    const numbering = numberReply(props.onCheck === undefined ? undefined : keepNumber);
    replies.send(
      () => props.onSend(message, sending.images, numbering),
      () => {
        setText("");
        keepNumber("");
      },
      (error: unknown) => {
        keepNumber("");
        attachments.restore(sending);
        setFailure(commandFailure({ id: "conversation.reply.failed" }, error));
      },
    );
  };
  const tray = attachments.tray(intl);
  const [focused, setFocused] = useState(false);
  const opened = focused || text !== "" || busy;
  // At rest the button shows only when it can act: what waits can be sent, or the turn stopped.
  const acts = opened || stops || attachments.holds;
  return (
    // Paste reaches the card from its field, where the person pastes.
    <div className={styles.composer} onPaste={attachments.paste} onBlur={mentions.close}>
      <InputCard
        surface="floating"
        layout={opened ? "open" : "line"}
        onFocusWithin={setFocused}
        onSubmit={send}
        dropHint={dragging ? intl.formatMessage({ id: "conversation.files.drop" }) : undefined}
        attachments={
          /* motion: Coming and going */
          tray.images.length === 0 && tray.files.length === 0 ? undefined : (
            <AttachmentTray
              surface="floatingCard"
              images={tray.images}
              files={tray.files}
              onRemove={attachments.remove}
              onOpenImage={(index) => open(tray.images, index)}
              onOpenFile={(key) => {
                const path = attachments.pathOf(key);
                if (path !== undefined) files.reveal(path);
              }}
            />
          )
        }
      >
        <InputField
          size="body"
          rows={opened ? OPEN_LINES : 1}
          maxLines={MAX_LINES}
          label={intl.formatMessage({ id: "conversation.reply.label" })}
          placeholder={
            props.waiting ?? intl.formatMessage({ id: "conversation.reply.placeholder" })
          }
          disabled={props.waiting !== undefined}
          readOnly={busy}
          value={text}
          onChange={(value) => {
            setText(value);
            mentions.update();
          }}
          onSubmit={send}
          onEscape={stop}
          onKey={mentions.onKey}
          decorate={
            props.mentionables === undefined || props.mentionables.length === 0
              ? undefined
              : (value) => <MentionText text={value} inField />
          }
          suggestions={mentions.aria}
          ref={field}
        />
        {mentions.list}
        <ReplyButton
          shown={acts}
          stops={stops}
          disabled={!stops && (empty || attachments.preparing || busy)}
          onStop={stop}
        />
      </InputCard>
      <ReplyAlert alert={alert} notice={attachments.notice} />
    </div>
  );
}

/**
 * The reply card's one button: send, or stop while the agent's turn can be stopped. Once shown, it
 * stays while the card can act, and its icon changes in place.
 */
function ReplyButton(props: {
  shown: boolean;
  stops: boolean;
  disabled: boolean;
  onStop: (() => void) | undefined;
}) {
  const intl = useIntl();
  const { stops } = props;
  return (
    <Presence as="span">
      {!props.shown ? null : (
        <IconButton
          round
          type={stops ? "button" : "submit"}
          disabled={props.disabled}
          label={
            stops
              ? intl.formatMessage({ id: "conversation.stop" })
              : intl.formatMessage({ id: "conversation.reply.send" })
          }
          icon={
            <Presence as="span" contentKey={stops ? "stop" : "send"}>
              {stops ? <StopIcon size="lg" /> : <ArrowUpIcon size="lg" />}
            </Presence>
          }
          onClick={stops ? props.onStop : undefined}
        />
      )}
    </Presence>
  );
}

/**
 * What failed under the reply card: a command the session host or the core refused, which opens to
 * its code, or a line that says what it is in its own words, such as a reply the core could not
 * route or one nobody can tell about.
 */
type ReplyFailure = CommandFailure | { readonly id: string; readonly code: string };

/** A sending or stopping that failed, with the code and parameters it opens to. */
function commandFailure(message: { id: string }, error: unknown): CommandFailure {
  const parameters = error instanceof RequestFailure ? error.parameters : {};
  // As message numbers are drawn: `getRandomValues` works where `randomUUID` needs a secure origin.
  const key = crypto.getRandomValues(new Uint32Array(2)).join("-");
  return { id: message.id, code: failureCode(error), parameters, key };
}

/**
 * The line under the reply card: a failure to send or route, else an attachment notice. One
 * replacing another crossfades in place (ADE motion, "Changing in place").
 */
function ReplyAlert(props: { alert: ReplyFailure | null; notice: MessageDescriptor | null }) {
  const { alert, notice } = props;
  return (
    <Presence
      className={styles.error}
      contentKey={alert !== null ? alert.id : notice !== null ? "attachments" : "none"}
    >
      {alert === null ? (
        notice === null ? null : (
          <InlineAlert size="meta">
            <FormattedMessage {...notice} values={attachmentNoticeValues} />
          </InlineAlert>
        )
      ) : "parameters" in alert ? (
        // Each failure starts closed, also when the one before it was opened.
        <FailureLine key={alert.key} failure={alert} />
      ) : (
        <InlineAlert size="meta">
          <FormattedMessage id={alert.id} values={{ code: alert.code }} />
        </InlineAlert>
      )}
    </Presence>
  );
}

/**
 * A reply on its way keeps its words in the card, which reads only until the agent has them. Its
 * number is kept beside the draft, so a restart can ask after it.
 */
function useReplies(input: {
  draftKey: string | undefined;
  onCheck: ((messageId: string) => Promise<ReplyOutcome>) | undefined;
  setText: (text: string) => void;
  setFailure: (failure: ReplyFailure | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [replies] = useState(() => new ReplySending(setBusy));
  const drafts = useDrafts();
  const numberKey = input.draftKey === undefined ? undefined : `${input.draftKey}\u0000sending`;
  const keepNumber = (messageId: string) => {
    if (numberKey !== undefined) drafts.write(numberKey, messageId);
  };
  const { onCheck, setText, setFailure } = input;
  useResumedReply({ numberKey, drafts, replies, onCheck, setText, setFailure });
  return { busy, replies, keepNumber };
}

/**
 * Asks after the reply the card held when the app ended, once, and reads only until the answer:
 * one its agent has leaves the card, one that came back is the person's to send again, and one
 * nobody can tell about says so.
 */
function useResumedReply(input: {
  numberKey: string | undefined;
  drafts: Drafts;
  replies: ReplySending;
  onCheck: ((messageId: string) => Promise<ReplyOutcome>) | undefined;
  setText: (text: string) => void;
  setFailure: (failure: ReplyFailure | null) => void;
}) {
  const { numberKey, drafts, replies, onCheck, setText, setFailure } = input;
  useEffect(() => {
    if (numberKey === undefined || onCheck === undefined) return;
    const messageId = drafts.read(numberKey);
    if (messageId === "") return;
    replies.resume(
      () => onCheck(messageId),
      (outcome) => {
        drafts.write(numberKey, "");
        if (outcome === "written") setText("");
        if (outcome === "unknown") setFailure({ id: "notice.work_message_unsure", code: outcome });
      },
    );
  }, [numberKey, drafts, replies, onCheck, setText, setFailure]);
}
