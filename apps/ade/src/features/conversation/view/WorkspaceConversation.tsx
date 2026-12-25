import type { ImageMark } from "@lervo/session-host-contract";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { useIntl } from "react-intl";
import { useShallow } from "zustand/react/shallow";

import { type PreparedImage, useApplicationCommands, useSessionHost } from "../../../ports";
import { type HostFeature, useAskHostKnows, useHostKnows } from "../../connection";
import { isRunning, useWorkspaceStore, visibleStatus } from "../../workspaces";
import { backedWorkReader } from "../model/backed-work";
import { ConversationController } from "../model/controller";
import { remember, sentImages } from "../model/images";
import { laneOf, LEAD_LANE } from "../model/questions";
import {
  checkHeld,
  type Holding,
  type MessageNumbering,
  replyTaken,
  type SentReply,
} from "../model/reply-sending";
import { useRoomStore } from "../model/room-store";
import type { ConversationSource } from "../model/source";
import { StandInConversation } from "../model/stand-in-conversation";
import { NOTHING_QUEUED, replied, stillQueued } from "../model/turns";
import { startNotices } from "./StartNotice";
import { ConversationPane } from "./ConversationPane";
import { useConversationLine } from "./conversation-line";
import { useLeadActivity } from "./lead-activity";
import { BackedWorkProvider } from "./mention-judgment";
import { useRoom } from "./room";

/** How far before the send a reply's item may be stamped, by the core's clock. */
const QUEUED_SKEW_MS = 1_000;

/** The longest a sent reply's line waits for the turn's status before it lets the reply go. */
const SENT_WAIT_MS = 5_000;

/**
 * One workspace's native conversation: the controller's lifetime follows the session. While the
 * core creates the workspace of work just sent, it is that work's conversation: the instruction
 * as the first message, the working line, and a reply card that waits for the session (ADE motion,
 * "Starting work from the start screen"). The pane stays mounted when the session arrives, so
 * only what differs changes, in place.
 */
export function WorkspaceConversation(props: {
  /** The workspace and its session; null while the core creates the workspace. */
  workspaceId: string | null;
  sessionId: string | null;
  /** The instruction that started the work, when the view continues the starting workspace. */
  firstMessage?: string | undefined;
  /** The images pasted with that instruction. */
  firstImages?: readonly ImageMark[] | undefined;
  /** Whether the session last ran in another mode and must reopen in the native conversation. */
  reopenNatively?: boolean;
  /** What the work just started without, when the core said so. */
  baseNotice?: { code: string; upstream: string | null } | null;
  /** The core's code when the proposed Product Owner could not be hired for this work. */
  hireFailure?: string | null;
  /** The failed step's code when the core could not set up this work's coordination. */
  coordinationFailure?: string | null;
}) {
  const intl = useIntl();
  const host = useSessionHost();
  const { workspaceId, sessionId, firstMessage, firstImages, reopenNatively = false } = props;
  const baseNotice = props.baseNotice ?? null;
  const hireFailure = props.hireFailure ?? null;
  const coordinationFailure = props.coordinationFailure ?? null;
  const pagesNameSequence = useAskHostKnows("pageSequence");
  const source = useMemo(
    () =>
      workspaceId === null || sessionId === null
        ? new StandInConversation(firstMessage ?? "", Date.now, firstImages)
        : new ConversationController(host, {
            workspaceId,
            sessionId,
            reopenNatively,
            pagesNameSequence,
            running: isRunning(useWorkspaceStore.getState().statuses[sessionId]),
            ...(firstMessage === undefined ? {} : { firstMessage }),
            ...(firstImages === undefined ? {} : { firstImages }),
          }),
    [host, workspaceId, sessionId, firstMessage, firstImages, reopenNatively, pagesNameSequence],
  );
  const commands = useApplicationCommands();
  const room = useRoom({ host, commands, workspaceId, sessionId });
  const working = useWorkspaceStore(
    (store) => sessionId !== null && visibleStatus(store.statuses[sessionId]) === "working",
  );
  const starting = sessionId === null;
  // Only a session host that knows `session.interrupt`, and a core that advertises
  // `decoder.interrupt`, can stop a turn.
  const stops = useBothKnow("interrupt", "decoder.interrupt");
  const [queuedSince, markQueued] = useQueuedSince(source, sessionId);
  // Only a core that advertises `decoder.images` carries images, and only one that advertises
  // `message.read` keeps the whole of a message, each through a session host that knows it.
  const takesImages = useBothKnow("images", "decoder.images");
  const readsMessages = useBothKnow("messages", "message.read");
  const { stopping, stop } = useStop(source, working);
  const { holding, hold, check, markSent } = useHeldReply(source, working);
  const send = async (
    text: string,
    images: readonly PreparedImage[],
    numbering?: MessageNumbering,
  ) => {
    markQueued();
    const release = hold(stopping ? "starting" : "sending");
    try {
      // The bubble draws the images it carries from the cache, without asking the session host.
      await remember(images);
      // A turn routed to other agents is sent too: the line holds it until one of them works,
      // instead of dropping it between the send and their status.
      const routed = await room.route(text);
      if (routed !== null) {
        markSent(routed);
        return;
      }
      // Only a session host that knows `message.check` takes the interface's number.
      await source.send(text, sentImages(images), readsMessages ? numbering : undefined);
      markSent(null);
    } finally {
      release();
    }
  };

  const lead = useLeadActivity({ sessionId, stopping, holding });
  const people = useConversationLine({
    sessionId,
    leadAgentId: useWorkspaceStore(
      (store) =>
        store.workspaces.find((candidate) => candidate.workspaceId === workspaceId)?.agentId ??
        null,
    ),
  });
  const line = people.lineAgents(lead);
  // Only a core that advertises `decoder.questions` shows choices and answers them, through a
  // session host that knows `session.answer`. A joined agent's question goes to its own session.
  const answers = useBothKnow("answers", "decoder.questions");
  const answer = useMemo(
    () =>
      sessionId === null || !answers
        ? undefined
        : async (itemId: string, questionId: string, answers: Readonly<Record<string, string>>) => {
            await host.request({
              kind: "session.answer",
              sessionId: laneOf(itemId) === LEAD_LANE ? sessionId : laneOf(itemId),
              questionId,
              answers: { ...answers },
            });
          },
    [host, sessionId, answers],
  );
  return (
    <WorkReading workspaceId={workspaceId}>
      <ConversationPane
        source={source}
        line={line}
        background={people.background}
        paused={room.pause}
        draftKey={workspaceId === null ? undefined : `reply:${workspaceId}`}
        waiting={starting ? intl.formatMessage({ id: "conversation.reply.starting" }) : undefined}
        onStop={working && !starting && !stopping && stops ? stop : undefined}
        continues={firstMessage !== undefined}
        onSend={send}
        onCheck={check}
        acceptsImages={takesImages}
        readsMessages={readsMessages}
        mentionables={room.mentionables}
        onAnswer={answer}
        queuedSince={queuedSince}
        notice={
          /* motion: Lervo notices in the conversation */
          startNotices({ baseNotice, hireFailure, coordinationFailure })
        }
      />
    </WorkReading>
  );
}

/**
 * The reply the card holds until the agent takes it, as the working line words it (Orin and Yuna,
 * 2026-12-02): one written during a stop waits for the agent to start, one the card held when the
 * app ended is asked after, and any other is being sent.
 */
function useHeldReply(source: ConversationSource, working: boolean) {
  const [held, setHeld] = useState<{ source: ConversationSource; holding: Holding } | null>(null);
  const hold = useCallback(
    (holding: Holding) => {
      setHeld({ source, holding });
      return () => setHeld((current) => (current?.source === source ? null : current));
    },
    [source],
  );
  const check = useCallback(
    (messageId: string) => checkHeld(hold, () => source.checkMessage(messageId)),
    [source, hold],
  );
  // A reply that was sent stays "sending" until the turn of an agent it went to shows it works,
  // instead of leaving the line empty between the end of the send call and the status (ADE
  // motion, rule 2; audit 3). It went to the lead, or, routed, to the agents it names instead. It
  // lets go once one of them works, when the conversation changes, or after `SENT_WAIT_MS`
  // without a status.
  const [sent, setSent] = useState<SentReply<ConversationSource> | null>(null);
  const lanes = useRoomStore((store) => store.members);
  const statuses = useWorkspaceStore((store) => store.statuses);
  const taken =
    sent !== null &&
    replyTaken(
      sent,
      working,
      Object.values(lanes),
      (sessionId) => visibleStatus(statuses[sessionId]) === "working",
    );
  if (sent !== null && (taken || sent.source !== source)) setSent(null);
  useEffect(() => {
    if (sent === null) return;
    const timer = setTimeout(() => setSent(null), SENT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [sent]);
  const markSent = useCallback((to: readonly string[] | null) => setSent({ source, to }), [source]);
  const holding =
    held?.source === source ? held.holding : sent?.source === source ? "sending" : null;
  return { holding, hold, check, markSent };
}

/**
 * Since when the replies wait in each session of the conversation whose agent worked as they were
 * sent: such a reply waits for that agent's next step, and at the latest until its turn ends or the
 * conversation changes. It resets during render. `markQueued` marks a reply sent now.
 */
function useQueuedSince(source: ConversationSource, leadSessionId: string | null) {
  const members = useRoomStore((store) => store.members);
  const working = useWorkspaceStore(
    useShallow((store) => {
      const works = (sessionId: string) => visibleStatus(store.statuses[sessionId]) === "working";
      const joined = Object.keys(members).filter(works);
      return leadSessionId !== null && works(leadSessionId) ? [LEAD_LANE, ...joined] : joined;
    }),
  );
  const [queued, setQueued] = useState({ source, since: NOTHING_QUEUED });
  const since = queued.source === source ? stillQueued(queued.since, working) : NOTHING_QUEUED;
  if (queued.source !== source || queued.since !== since) setQueued({ source, since });
  const markQueued = () =>
    setQueued({ source, since: replied(since, working, Date.now() - QUEUED_SKEW_MS) });
  return [since, markQueued] as const;
}

/**
 * Whether the source was asked to stop: the working line says so until the turn ends, which its
 * notice confirms. It resets during render when the turn ends or the conversation changes.
 */
function useStop(source: ConversationSource, working: boolean) {
  const [stopped, setStopped] = useState<ConversationSource | null>(null);
  if (stopped !== null && (!working || stopped !== source)) setStopped(null);
  const stop = async () => {
    setStopped(source);
    try {
      await source.interrupt();
    } catch (failure) {
      setStopped(null);
      throw failure;
    }
  };
  return { stopping: stopped === source, stop };
}

/**
 * Gives the conversation its reader of backed work. Only a core that advertises `work.read`,
 * through a session host whose contract knows its result, opens a backed name's work.
 */
function WorkReading(props: { workspaceId: string | null; children: ReactNode }) {
  const { workspaceId } = props;
  const commands = useApplicationCommands();
  const readsWork = useBothKnow("workRead", "work.read");
  const read = useMemo(
    () => (workspaceId === null || !readsWork ? null : backedWorkReader(commands, workspaceId)),
    [commands, workspaceId, readsWork],
  );
  return <BackedWorkProvider value={read}>{props.children}</BackedWorkProvider>;
}

/** Whether the session host knows `feature` and the core advertises `command`. */
function useBothKnow(feature: HostFeature, command: string): boolean {
  const host = useHostKnows(feature);
  const core = useWorkspaceStore((store) => store.advertisedCommands?.includes(command) === true);
  return host && core;
}
