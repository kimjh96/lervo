import { type ConversationItem, noticeSentence } from "@lervo/session-host-contract";
import { type ComponentType, lazy, type ReactNode, Suspense } from "react";
import { FormattedMessage, FormattedTime, type MessageDescriptor } from "react-intl";

import { attachedFiles } from "../model/files";
import { useRoomStore } from "../model/room-store";
import { useConversationStore } from "../model/store";
import { QuestionChoices } from "./ChoiceCard";
import { ClaimLine, isClaimLine } from "./ClaimLine";
import { ExchangeLine, isExchangeLine } from "./ExchangeLine";
import { isStartFailedLine, StartFailedLine } from "./StartFailedLine";
import { MessageFiles } from "./MessageFiles";
import { MessageImages } from "./MessageImages";
import type { InlineMark } from "./markdown";
import { usePacedText } from "./paced";
import styles from "./renderers.module.css";
import { ToolLine } from "./ToolLine";
import { UnknownNotice } from "./UnknownNotice";
import { MentionText, useAgentStore } from "../../agents";
import { useWorkspaceStore } from "../../workspaces";
import { goesWhenOver } from "../model/notices-over";
import { showsNothing } from "../model/shown-items";
import { useNoticeOver } from "./notices-over-context";
import { Presence } from "../../../ui/Presence";
import { UnsureMessage } from "./UnsureMessage";

type Renderer<Kind extends ConversationItem["kind"]> = ComponentType<{
  item: Extract<ConversationItem, { kind: Kind }>;
}>;

// The Markdown renderers load as their own chunk as soon as the interface starts, so the start
// screen's JavaScript stays within its budget and a conversation rarely waits for them.
let markdown: typeof import("./markdown") | null = null;
const loading = import("./markdown").then((module) => (markdown = module));
const Markdown = lazy(() => loading.then((module) => ({ default: module.Markdown })));
const InlineMarkdown = lazy(() => loading.then((module) => ({ default: module.InlineMarkdown })));

/** Text split at blank lines, one paragraph each, while the Markdown renderer loads. */
function Paragraphs(props: { text: string; className: string | undefined }) {
  const paragraphs = props.text.split(/\n{2,}/u);
  return (
    <div className={props.className}>
      {paragraphs.map((paragraph, index) => (
        // Paragraphs have no identity beyond their order within one immutable message.
        <p key={index}>{paragraph}</p>
      ))}
    </div>
  );
}

/**
 * The user's message in its bubble, with the images it carried and then the files it named above
 * its text (approved image mockup, "A"; file mockup, "A"; Lervo ADE sessions, "Images in a
 * message" and "Files in a message").
 */
function UserMessage({ item }: { item: Extract<ConversationItem, { kind: "user_message" }> }) {
  const images = item.images ?? [];
  const { text, paths } = attachedFiles(item.text);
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
        <MessageImages images={images} alone={text.length === 0 && paths.length === 0} />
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

/**
 * An agent's text as Markdown, as plain paragraphs until the renderer has loaded. `live` says the
 * text still streams.
 */
function AgentText(props: { text: string; className: string | undefined; live?: boolean }) {
  return (
    <div className={props.className}>
      <Suspense fallback={<Paragraphs text={props.text} className={undefined} />}>
        <Markdown text={props.text} live={props.live} />
      </Suspense>
    </div>
  );
}

/** One line of an agent's text with the marks its place shows, as written until the renderer loads. */
function AgentLine(props: { text: string; marks: readonly InlineMark[] }) {
  // A loaded chunk renders at once. React.lazy suspends on its first render even then, which
  // would show the line's symbols for a moment.
  if (markdown !== null) return <markdown.InlineMarkdown text={props.text} marks={props.marks} />;
  return (
    <Suspense fallback={props.text}>
      <InlineMarkdown text={props.text} marks={props.marks} />
    </Suspense>
  );
}

function AgentMessage({ item }: { item: Extract<ConversationItem, { kind: "agent_message" }> }) {
  // A joined agent's items carry its session in their identifier, so only this conversation's
  // own streaming items find an arrival time here.
  const arrivedAt = useConversationStore((store) => store.grownAt[item.itemId]);
  const text = usePacedText(item.text, arrivedAt);
  // The reply streams until its item completes and the pacer has shown all of it.
  const live = item.state === "streaming" || text.length < item.text.length;
  return <AgentText text={text} live={live} className={styles.agent} />;
}

function Question({ item }: { item: Extract<ConversationItem, { kind: "question" }> }) {
  const { choices } = item;
  if (choices === undefined) return <AgentText text={item.text} className={styles.question} />;
  return (
    <QuestionChoices
      item={{ ...item, choices }}
      text={(text) => <AgentText text={text} className={styles.agent} />}
      line={(text, marks) => <AgentLine text={text} marks={marks} />}
    />
  );
}

/**
 * The text of each Lervo notice code the interface knows. The core's codes are an open set, so
 * an unknown code shows the sentence it carries, or `UnknownNotice`'s own.
 */
const noticeMessages: Readonly<Record<string, MessageDescriptor>> = {
  conversation_item_invalid: { id: "notice.conversation_item_invalid" },
  core_decoding_failed: { id: "notice.core_decoding_failed" },
  core_link_unavailable: { id: "notice.core_link_unavailable" },
  message_not_given: { id: "notice.message_not_given" },
  provider_turn_failed: { id: "notice.provider_turn_failed" },
  stop_unkept: { id: "notice.stop_unkept" },
  stop_unsaved: { id: "notice.stop_unsaved" },
  stopped_with_work: { id: "notice.stopped_with_work" },
  stopped_work_left: { id: "notice.stopped_work_left" },
  turn_stopped: { id: "notice.turn_stopped" },
  turns_waiting: { id: "notice.turns_waiting" },
  work_call_unrecorded: { id: "notice.work_call_unrecorded" },
  work_message_unrecorded: { id: "notice.work_message_unrecorded" },
  work_turn_unrecorded: { id: "notice.work_turn_unrecorded" },
  owner_words_unsaved: { id: "notice.owner_words_unsaved" },
  work_stop_unsaved: { id: "notice.work_stop_unsaved" },
};

/** The sentence of a notice, or none for a code the interface does not know. */
function noticeMessageOf(
  item: Extract<ConversationItem, { kind: "lervo_notice" }>,
): MessageDescriptor | undefined {
  if (item.code === "work_inactive")
    return item.parameters.reason === undefined
      ? { id: "notice.work_inactive.upgrading" }
      : { id: "notice.work_inactive.failed" };
  return Object.hasOwn(noticeMessages, item.code) ? noticeMessages[item.code] : undefined;
}

/**
 * What a conversation's room did (Lervo ADE rooms, "The ADE"): a quiet line without a mark or a
 * source, like a tool line, because it records the agents' coordination rather than speaking.
 */
const roomMessages: Readonly<Record<string, MessageDescriptor>> = {
  room_joined: { id: "room.joined" },
  room_delivery_failed: { id: "room.deliveryFailed" },
  room_rejoin_failed: { id: "room.rejoinFailed" },
  room_resume_unavailable: { id: "room.resumeUnavailable" },
  claim_deferred: { id: "room.claimDeferred" },
  // The `Stop` gate's lines for the lead (ADR-0696).
  commitment_unfinished: { id: "room.commitmentUnfinished" },
  commitment_gate_unchecked: { id: "room.commitmentGateUnchecked" },
};

/**
 * A room line that names another conversation, which it opens (Lervo ADE rooms, "How an agent
 * starts a conversation"): the one an agent started from here, or the one this was started in.
 */
const startedMessages: Readonly<Record<string, MessageDescriptor>> = {
  conversation_started: { id: "room.conversationStarted" },
  conversation_started_by: { id: "room.conversationStartedBy" },
  work_sent: { id: "room.workSent" },
  work_held: { id: "room.workHeld" },
  work_sent_from: { id: "room.workSentFrom" },
  // A report up from a sub-conversation, and the answer back down (ADR-0666).
  reported_to: { id: "room.reportedTo" },
  reported_from: { id: "room.reportedFrom" },
  answered_to: { id: "room.answeredTo" },
  answered_from: { id: "room.answeredFrom" },
};

/** The lines that carry the other conversation's title; the rest name it from the list. */
const TITLED = new Set(["conversation_started", "work_sent", "work_held"]);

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
            relation: String(item.parameters.relation ?? ""),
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
    <button
      type="button"
      className={styles.roomLink}
      disabled={known === undefined}
      onClick={() => select(workspaceId)}
    >
      {chunks}
    </button>
  );
  return (
    <p className={styles.roomLine}>
      <FormattedMessage
        {...startedMessages[item.code]}
        values={{ agent, title, link, ...held, relation: String(item.parameters.relation ?? "") }}
      />
    </p>
  );
}

/**
 * What the lead answered in another conversation (Lervo ADE rooms, "Mentioning across
 * conversations"): "Ciel answered Iris in Log format", which opens that conversation.
 */
function AnsweredLine({ item }: { item: Extract<ConversationItem, { kind: "lervo_notice" }> }) {
  const workspaceId = String(item.parameters.workspace ?? "");
  const known = useWorkspaceStore((store) =>
    store.workspaces.find((workspace) => workspace.workspaceId === workspaceId),
  );
  const select = useWorkspaceStore((store) => store.select);
  const values = {
    agent: String(item.parameters.agent ?? ""),
    from: String(item.parameters.from ?? ""),
  };
  if (known === undefined)
    return (
      <p className={styles.roomLine}>
        <FormattedMessage id="room.answeredElsewhereUnlisted" values={values} />
      </p>
    );
  const link = (chunks: ReactNode) => (
    <button type="button" className={styles.roomLink} onClick={() => select(workspaceId)}>
      {chunks}
    </button>
  );
  return (
    <p className={styles.roomLine}>
      <FormattedMessage
        id="room.answeredElsewhere"
        values={{ ...values, title: known.title ?? known.branch, link }}
      />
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
  if (item.code === "room_answered_elsewhere") return <AnsweredLine item={item} />;
  if (isClaimLine(item.code)) return <ClaimLine item={item} />;
  if (isStartFailedLine(item)) return <StartFailedLine item={item} />;
  if (isExchangeLine(item)) return <ExchangeLine item={item} />;
  if (Object.hasOwn(roomMessages, item.code))
    return (
      <p className={styles.roomLine}>
        <FormattedMessage {...roomMessages[item.code]} values={{ ...item.parameters }} />
      </p>
    );
  if (item.code === "work_message_unsure")
    return (
      <UnsureMessage
        line={item.itemId}
        text={String(item.parameters.text ?? "")}
        message={typeof item.parameters.message === "string" ? item.parameters.message : undefined}
      />
    );
  const message = noticeMessageOf(item);
  if (message === undefined)
    return (
      <UnknownNotice
        line={item.itemId}
        code={item.code}
        sentence={noticeSentence(item.parameters)}
      />
    );
  return (
    <p className={styles.notice}>
      <span className={styles.source}>
        <FormattedMessage id="app.name" />
      </span>
      <span className={styles.sentence}>
        <FormattedMessage {...message} values={{ ...item.parameters }} />
      </span>
    </p>
  );
}

/**
 * A message another agent session sent this one: at the start of the line like the agent's words,
 * but framed and named, so it never reads as the person's message or the agent's own.
 */
function PeerMessage({ item }: { item: Extract<ConversationItem, { kind: "peer_message" }> }) {
  // Work this conversation's lead sent itself from another conversation it leads goes unnamed:
  // the line above names that conversation, and "From Kian" read as Kian writing to Kian (owner,
  // 2026-11-29).
  const lead = useRoomStore((store) => store.leadAgentId);
  const own = useAgentStore(
    (store) => store.agents.find((agent) => agent.agentId === lead)?.displayName === item.from,
  );
  return (
    <div className={styles.peer}>
      {/* motion: Fixed parts */}
      {own ? null : (
        <span className={styles.peerFrom}>
          <FormattedMessage id="conversation.peer.from" values={{ name: item.from }} />
        </span>
      )}
      <p className={styles.peerText}>{item.text}</p>
    </div>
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

export function ConversationItemView({ item }: { item: ConversationItem }) {
  const Render = renderers[item.kind] as Renderer<typeof item.kind>;
  return <Render item={item as never} />;
}
