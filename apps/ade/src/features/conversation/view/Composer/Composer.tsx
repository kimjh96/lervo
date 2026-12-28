import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { useStore } from "zustand";
import { AttachmentTray, Button, InlineAlert, InputCard, InputField, Presence } from "@lervo/ui";

import { failureCode, RequestFailure, useFiles } from "../../../../ports";
import { MentionText, useAgentStore } from "../../../agents";
import styles from "./Composer.module.css";
import { withAttachedFiles } from "../../model/message-files";
import type { NoticeWords } from "./attaching";
import { useAttachments, viewable } from "./attachments";
import { useOpenImages } from "../ImageOpener/ImageOpener";
import { useDraft } from "./draft";
import { type CommandFailure, FailureLine } from "../FailureLine/FailureLine";
import { useFileDrop } from "./file-drop";
import type { Mentionable } from "../../model/mentionables";
import { joinedWords } from "../../model/joined-words";
import { outgoingMarks } from "../../model/outgoing-marks";
import { JOIN_IMAGES_UNSUPPORTED } from "../../model/joining-images";
import { UNSURE_MESSAGE } from "../../model/notices-over";
import {
  IMAGES_LOST,
  lacking,
  lostImages,
  replyKey,
  type ReturnCause,
  type ReturnedReplies,
} from "../../model/outgoing-reply";
import type { ReplyOutbox } from "../../model/reply-outbox";
import { useMentions } from "./mentions";
import { ReplyButton } from "../ReplyButton/ReplyButton";

/** Lines the input grows to before it scrolls. */
const MAX_LINES = 8;

/**
 * The reply card (composer mockup v4 B, without its attach button). It is one line, its placeholder
 * alone at rest, and stays one line while the person types: it grows only when the text wraps or
 * the person starts a new line, with its button at the end of the last line, as before 0.24.0
 * (owner, 2026-12-06). Enter sends; Shift+Enter starts a new line; composition is respected. The
 * input grows with its text and keeps it as a draft under `draftKey`. Sending empties the card in
 * the press itself, and a reply that comes back puts its words and attachments back. While the
 * agent's turn can be stopped, the empty card's button stops it and Escape does too; typed text
 * turns the button back into send, so a reply can still go. Pasted images wait as thumbnails above
 * the field and go with the next
 * reply, which may be images alone (image mockup, "1"). Other files, pasted or dropped anywhere on
 * the window, wait as chips beside them and go as their paths at the end of the text (file mockup,
 * "A"). What waits takes its own line above the field, at rest too, where send shows at the end of
 * the field's one line, since what waits can go alone.
 */
/** What the reply card takes. */
interface ComposerProps {
  /** Where a reply goes in the press that sends it, and where one that comes back waits. */
  outbox: ReplyOutbox;
  /** Hears that a reply left the card. */
  onSent?: (() => void) | undefined;
  /** Stops the agent's running turn, while it can be stopped. */
  onStop?: (() => Promise<void>) | undefined;
  draftKey?: string | undefined;
  /** Shown in place of the placeholder while replies cannot be sent yet. */
  waiting?: string | undefined;
  /** Whether the session host and the core carry images in a reply. */
  acceptsImages?: boolean | undefined;
  /** The agents `@` offers: the conversation's, then the rest of the team (Lervo ADE rooms). */
  mentionables?: readonly Mentionable[] | undefined;
  /** The core's code when it could not route the conversation's last turn to its mentions. */
  unrouted?: string | null | undefined;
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
  // A turn whose mentions the core could not route went to the lead only, and says so.
  const unrouted = props.unrouted ?? null;
  const partly = usePartlyReached(props.outbox);
  const alert =
    failure ??
    partly ??
    (unrouted === null
      ? null
      : { id: "conversation.route.failed", code: unrouted, parameters: {}, key: unrouted });
  const files = useFiles();
  const attachments = useAttachments({
    acceptsImages: props.acceptsImages === true,
    resetKey: props.draftKey,
    unkept: useStore(props.outbox.store, ({ replies }) =>
      replies.some((reply) => reply.unkept && reply.stage !== "sent"),
    ),
  });
  useReturnedReplies(props.outbox, {
    // What the person typed since stays, after the words that come back.
    words: (words) => setText(joinedWords([...words, text])),
    restore: attachments.restore,
    failed: setFailure,
  });
  const dragging = useFileDrop(attachments.drop);
  const { onStop } = props;
  const stop =
    onStop === undefined
      ? undefined
      : () => {
          setFailure(null);
          onStop().catch((error: unknown) => {
            setFailure({
              id: "conversation.stop.failed",
              ...refusalOf(error),
              key: failureKey(),
            });
          });
        };
  const empty = text.trim().length === 0 && !attachments.holds;
  const stops = stop !== undefined && empty && !attachments.preparing;
  const send = () => {
    const words = text.trim();
    if (empty || attachments.preparing) return;
    const { images, files: attached, lent } = attachments.take();
    const paths = attached.map((file) => file.path);
    const key = replyKey();
    // The field empties in this press, and React draws it before the next one, so no press finds
    // the words again.
    setText("");
    setFailure(null);
    attachments.clearNotice();
    props.outbox.post({
      key,
      text: withAttachedFiles(words, paths),
      marks: outgoingMarks(key, images),
      card: { words, images, files: attached },
      lent,
    });
    props.onSent?.();
  };
  const tray = attachments.tray(intl);
  // The button shows only when it can act: there is text or what waits to send, or a turn to stop.
  // A press on the empty card moves nothing (mockup ade-owner-feedback-0606, item 1).
  const acts = text !== "" || stops || attachments.holds;
  return (
    // Paste reaches the card from its field, where the person pastes.
    <div className={styles.composer} onPaste={attachments.paste} onBlur={mentions.close}>
      <InputCard
        surface="floating"
        layout="line"
        onSubmit={send}
        dropHint={dragging ? intl.formatMessage({ id: "conversation.files.drop" }) : undefined}
        attachments={
          /* motion: Coming and going */
          tray.images.length === 0 && tray.files.length === 0 ? undefined : (
            <AttachmentTray
              images={tray.images}
              files={tray.files}
              onRemove={attachments.remove}
              onOpenImage={(index) => open(...viewable(tray.images, index))}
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
          rows={1}
          maxLines={MAX_LINES}
          label={intl.formatMessage({ id: "conversation.reply.label" })}
          placeholder={
            props.waiting ?? intl.formatMessage({ id: "conversation.reply.placeholder" })
          }
          disabled={props.waiting !== undefined}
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
          disabled={!stops && (empty || attachments.preparing)}
          onStop={stop}
        />
      </InputCard>
      <ReplyAlert alert={alert} notice={attachments.notice(intl)} />
    </div>
  );
}

/** What failed under the reply card: a line that opens to its code, with its ways on beside it. */
type ReplyFailure = CommandFailure & { readonly actions?: ReactNode };

/** Tells a failure from an earlier one with the same sentence. */
const failureKey = () =>
  // As message numbers are drawn: `getRandomValues` works where `randomUUID` needs a secure origin.
  crypto.getRandomValues(new Uint32Array(2)).join("-");

/** The code and parameters a failed request opens to. */
const refusalOf = (error: unknown): Pick<CommandFailure, "code" | "parameters"> => ({
  code: failureCode(error),
  parameters: error instanceof RequestFailure ? error.parameters : {},
});

/** The code and parameters that replies, which their agents may not have, open to. */
function causeOf(
  cause: ReturnCause | null,
  images: number,
): Pick<CommandFailure, "code" | "parameters"> {
  if (cause?.kind === "failed") return refusalOf(cause.failure);
  return {
    code: cause === null || cause.kind === "unsure" ? UNSURE_MESSAGE : IMAGES_LOST,
    parameters: images > 0 ? { images } : {},
  };
}

/**
 * The first reply that some of the agents it mentions may not have, named where the team list knows
 * them, with its way on: sending it to
 * those alone, or leaving it. It stays in the conversation, so the card takes no words back. When
 * the app ended since, its images are gone, and the line says so before it is sent without them.
 */
function usePartlyReached(outbox: ReplyOutbox): ReplyFailure | null {
  const intl = useIntl();
  const team = useAgentStore((store) => store.agents);
  const reply = useStore(outbox.store, (state) =>
    state.replies.find((candidate) => candidate.stage === "partly"),
  );
  if (reply === undefined) return null;
  const { key, cause } = reply;
  const images = lostImages(reply);
  const names = lacking(reply).flatMap(
    (agentId) => team.find((agent) => agent.agentId === agentId)?.displayName ?? [],
  );
  const named = names.length > 0 && names.length === lacking(reply).length;
  return {
    ...partlyMessage(named, images > 0),
    ...causeOf(cause, images),
    values: { images, count: names.length, agents: intl.formatList(names) },
    key,
    actions: (
      <>
        <Button variant="secondary" size="sm" onClick={() => outbox.retry(key)}>
          <FormattedMessage id="conversation.reply.partly.retry" />
        </Button>
        <Button variant="quiet" size="sm" onClick={() => outbox.letBe(key)}>
          <FormattedMessage id="conversation.reply.partly.dismiss" />
        </Button>
      </>
    ),
  };
}

function partlyMessage(named: boolean, imagesLost: boolean): { readonly id: string } {
  if (named)
    return imagesLost
      ? { id: "conversation.reply.partly.named.images_lost" }
      : { id: "conversation.reply.partly.named" };
  return imagesLost
    ? { id: "conversation.reply.partly.images_lost" }
    : { id: "conversation.reply.partly" };
}

/**
 * The line under the reply card: a failure to send or route, else an attachment notice. One
 * replacing another crossfades in place (ADE motion, "Changing in place").
 */
function ReplyAlert(props: { alert: ReplyFailure | null; notice: NoticeWords | null }) {
  const { alert, notice } = props;
  return (
    <Presence
      dwell={alert === null}
      className={styles.error}
      contentKey={alert !== null ? alert.id : notice !== null ? "attachments" : "none"}
    >
      {alert === null ? (
        notice === null ? null : (
          <InlineAlert size="meta">
            <FormattedMessage {...notice} />
          </InlineAlert>
        )
      ) : (
        // Each failure starts closed, also when the one before it was opened.
        <FailureLine key={alert.key} failure={alert} actions={alert.actions} />
      )}
    </Presence>
  );
}

/** Puts replies that came back into the card, in the frame they leave the conversation. */
function useReturnedReplies(
  outbox: ReplyOutbox,
  card: {
    words: (words: readonly string[]) => void;
    restore: ReturnType<typeof useAttachments>["restore"];
    failed: (failure: ReplyFailure | null) => void;
  },
) {
  const returned = useStore(outbox.store, (state) => state.returned);
  const take = useEffectEvent(() => {
    const back = outbox.takeReturned();
    if (back === null) return;
    const contents = back.replies.map((reply) => reply.card);
    card.words(contents.map((content) => content.words));
    card.restore(
      {
        images: contents.flatMap((content) => content.images),
        files: contents.flatMap((content) => content.files),
      },
      back.lent,
    );
    card.failed(returnFailure(back));
  });
  useLayoutEffect(() => {
    if (returned !== null) take();
  }, [returned]);
}

/**
 * Why replies came back, under the card, and how many of their images did not. One nothing was sent
 * of, with all it had, needs no words, and one whose images only could not be read leaves the words to
 * the card's notice, which says how they come back.
 */
function returnFailure({ cause, replies }: ReturnedReplies): ReplyFailure | null {
  const images = replies.reduce((sum, reply) => sum + lostImages(reply), 0);
  const gone = replies.some((reply) => !reply.unread && lostImages(reply) > 0);
  const message = returnMessage(cause, images, gone);
  return message === null
    ? null
    : { ...message, ...causeOf(cause, images), values: { images }, key: failureKey() };
}

function returnMessage(
  cause: ReturnCause,
  images: number,
  gone: boolean,
): { readonly id: string } | null {
  if (cause.kind === "failed")
    return failureCode(cause.failure) === JOIN_IMAGES_UNSUPPORTED
      ? { id: "conversation.reply.join_images_unsupported" }
      : { id: "conversation.reply.failed" };
  if (cause.kind === "unsure")
    return images > 0
      ? { id: "conversation.reply.unsure.images_lost" }
      : { id: "notice.work_message_unsure" };
  return gone ? { id: "conversation.reply.images_lost" } : null;
}
