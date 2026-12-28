import { type ConversationItem, noticeSentence } from "@lervo/session-host-contract";
import { type ComponentType, type ReactNode } from "react";
import { FormattedMessage, FormattedTime, type MessageDescriptor } from "react-intl";
import { Presence, TextButton } from "@lervo/ui";

import { attachedFiles } from "../../model/files";
import { laneOf } from "../../model/questions";
import { useRoomStore } from "../../model/room-store";
import { useConversationStore } from "../../model/store";
import { AgentText } from "../AgentText/AgentText";
import { AnswerBubble } from "../AnswerBubble/AnswerBubble";
import { ClaimLine, isClaimLine } from "../ClaimLine/ClaimLine";
import { OutgrownCommandLine, outgrownCommandOf } from "../OutgrownCommandLine/OutgrownCommandLine";
import { PeerMessage } from "../PeerMessage/PeerMessage";
import { ExchangeLine, isExchangeLine } from "../ExchangeLine/ExchangeLine";
import { isStartFailedLine } from "../StartFailedLine/start-failed";
import { StartFailedLine } from "../StartFailedLine/StartFailedLine";
import { MessageFiles } from "../MessageFiles/MessageFiles";
import { MessageImages } from "../MessageImages/MessageImages";
import { usePacedText } from "../paced";
import { useGrownText } from "../window-rows";
import styles from "../message-lines.module.css";
import { ToolLine } from "../ToolLine/ToolLine";
import { UnknownNotice } from "../UnknownNotice/UnknownNotice";
import { Notice } from "../Notice/Notice";
import { noticeSentenceOf } from "../notice-sentences";
import { MentionText } from "../../../agents";
import { useWorkspaceStore } from "../../../workspaces";
import { goesWhenOver, UNSURE_MESSAGE } from "../../model/notices-over";
import { showsNothing } from "../../model/shown-items";
import { HeldMessage } from "../HeldMessage/HeldMessage";
import { useHeldWord } from "../held-words-context";
import { useNoticeOver } from "../notices-over-context";
import { UnsureMessage } from "../UnsureMessage/UnsureMessage";
import { QuestionLine } from "../QuestionLine/QuestionLine";
import { useAnswerQuestion, useQuestions } from "../questions-context";

type Renderer<Kind extends ConversationItem["kind"]> = ComponentType<{
  item: Extract<ConversationItem, { kind: Kind }>;
}>;

/**
 * The user's message in its bubble, with the images it carried and then the files it named above
 * its text (approved image mockup, "A"; file mockup, "A"; Lervo ADE sessions, "Images in a
 * message" and "Files in a message").
 */
function UserMessage({ item }: { item: Extract<ConversationItem, { kind: "user_message" }> }) {
  const answer = useQuestions().threads.answers.get(item.itemId);
  const images = item.images ?? [];
  const { text, paths } = attachedFiles(item.text);
  if (answer !== undefined && images.length === 0 && paths.length === 0)
    return (
      <AnswerBubble
        answer={answer}
        text={text}
        createdAtMs={item.createdAtMs}
        className={styles.user}
      />
    );
  if (images.length === 0 && paths.length === 0)
    return (
      <p className={styles.user}>
        <MentionText text={text} />
      </p>
    );
  return (
    <div className={styles.user}>
      {/* motion: A message arrives live */}
      {images.length === 0 ? null : (
        <MessageImages
          images={images}
          lane={laneOf(item.itemId)}
          alone={text.length === 0 && paths.length === 0}
        />
      )}
      {/* motion: A message arrives live */}
      {paths.length === 0 ? null : <MessageFiles paths={paths} />}
      {/* motion: A message arrives live */}
      {text.length === 0 ? null : (
        <p className={styles.userText}>
          <MentionText text={text} />
        </p>
      )}
    </div>
  );
}

function AgentMessage({ item }: { item: Extract<ConversationItem, { kind: "agent_message" }> }) {
  // A joined agent's items carry its session in their identifier, so an item finds its arrival
  // time in one of the two stores only.
  const leadArrivedAt = useConversationStore((store) => store.grownAt[item.itemId]);
  const memberArrivedAt = useRoomStore((store) => store.grownAt[item.itemId]);
  const arrivedAt = leadArrivedAt ?? memberArrivedAt;
  const text = usePacedText(item.itemId, item.text, arrivedAt);
  // The reply streams until its item completes and the pacer has shown all of it.
  const live = item.state === "streaming" || text.length < item.text.length;
  // A message a later copy repeats gives its space back (`repeatedMessages`).
  const repeated = useNoticeOver(item.itemId);
  const held = useHeldWord(item.itemId);
  const words = <AgentText text={text} live={live} className={styles.agent} />;
  // A message after an answer a hook held stands behind that answer's line (`heldWords`).
  if (held !== undefined)
    return (
      <HeldMessage first={held.line === item.itemId} line={held.line} count={held.count}>
        {words}
      </HeldMessage>
    );
  return (
    <Presence enterOnMount={false}>
      {/* motion: A message arrives live */}
      {repeated ? null : words}
    </Presence>
  );
}

/**
 * An agent's question. One with choices that the interface can answer waits in the card above the
 * reply card, and keeps one line here (Lervo ADE sessions, "Questions"); any other shows as the
 * agent's text.
 */
function Question({ item }: { item: Extract<ConversationItem, { kind: "question" }> }) {
  const answers = useAnswerQuestion() !== undefined;
  const { choices } = item;
  if (choices === undefined || !answers)
    return <AgentText text={item.text} className={styles.question} />;
  return <QuestionLine question={{ ...item, choices }} />;
}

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

/**
 * A room line that names another conversation, which it opens (Lervo ADE rooms, "How an agent
 * starts a conversation"): the one an agent started from here, the one this was started in, and
 * held work. A handoff between conversations has no line ("No handoff lines").
 */
const startedMessages: Readonly<Record<string, MessageDescriptor>> = {
  conversation_started: { id: "room.conversationStarted" },
  conversation_started_by: { id: "room.conversationStartedBy" },
  work_held: { id: "room.workHeld" },
};

/** The lines that carry the other conversation's title; the rest name it from the list. */
const TITLED = new Set(["conversation_started", "work_held"]);

function StartedLine({ item }: { item: Extract<ConversationItem, { kind: "lervo_notice" }> }) {
  const workspaceId = String(item.parameters.workspace ?? "");
  const known = useWorkspaceStore((store) =>
    store.workspaces.find((workspace) => workspace.workspaceId === workspaceId),
  );
  const select = useWorkspaceStore((store) => store.select);
  const title = TITLED.has(item.code)
    ? String(item.parameters.title ?? "")
    : (known?.title ?? known?.branch ?? null);
  const agent = String(item.parameters.agent ?? "");
  // Held work names when it goes out at the earliest (ADR-0698).
  const { notBefore } = item.parameters;
  const held = {
    reason: String(item.parameters.reason ?? ""),
    time:
      typeof notBefore === "number" ? (
        <FormattedTime value={notBefore} hour="numeric" minute="2-digit" />
      ) : (
        ""
      ),
  };
  if (title === null && item.code !== "conversation_started_by")
    return (
      <p className={styles.roomLine}>
        <FormattedMessage
          {...startedMessages[item.code]}
          values={{
            agent,
            ...held,
            title: <FormattedMessage id="room.closedConversation" />,
            link: (chunks: ReactNode) => chunks,
          }}
        />
      </p>
    );
  if (title === null)
    return (
      <p className={styles.roomLine}>
        <FormattedMessage id="room.conversationStartedByElsewhere" values={{ agent }} />
      </p>
    );
  const link = (chunks: ReactNode) => (
    <TextButton tone="link" disabled={known === undefined} onClick={() => select(workspaceId)}>
      {chunks}
    </TextButton>
  );
  return (
    <p className={styles.roomLine}>
      <FormattedMessage {...startedMessages[item.code]} values={{ agent, title, link, ...held }} />
    </p>
  );
}

function LervoNotice({ item }: { item: Extract<ConversationItem, { kind: "lervo_notice" }> }) {
  const over = useNoticeOver(item.itemId);
  if (showsNothing(item)) return null;
  if (!goesWhenOver(item)) return <NoticeLine item={item} />;
  // A line that is over gives its space back; one that was over before it showed never had any.
  return (
    <Presence enterOnMount={false}>
      {over ? null : (
        <div className={styles.ending}>
          <NoticeLine item={item} />
        </div>
      )}
    </Presence>
  );
}

function NoticeLine({ item }: { item: Extract<ConversationItem, { kind: "lervo_notice" }> }) {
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

/**
 * The renderer of each item kind. A new kind adds a schema entry and a renderer here; the list
 * code does not change (ADE convention, "Extensibility and flexibility").
 */
const renderers: { [Kind in ConversationItem["kind"]]: Renderer<Kind> } = {
  user_message: UserMessage,
  agent_message: AgentMessage,
  question: Question,
  tool_activity: ToolLine,
  lervo_notice: LervoNotice,
  peer_message: PeerMessage,
};

/** An item with its text as streamed so far. Only the row that grows reads what a frame adds. */
export function ConversationItemView(props: { item: ConversationItem }) {
  const grown = useGrownText(props.item.itemId);
  const item = grown === undefined ? props.item : { ...props.item, text: grown };
  const Render = renderers[item.kind] as Renderer<typeof item.kind>;
  return <Render item={item as never} />;
}
