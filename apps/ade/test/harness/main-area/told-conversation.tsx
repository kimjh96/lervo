// The app's own view of a conversation, whose session host a driver speaks for: what reaches it goes
// through everything a message of a running session goes through, from the port to the rows.
import type { ConversationItem, HostMessage } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";

import { MainView } from "../../../src/app/MainView";
import { WorkspaceConversation } from "../../../src/features/conversation";
import { bindWorkspaces } from "../../../src/features/workspaces";
import {
  type Adapters,
  AdaptersProvider,
  type HostReplacement,
  type SessionHost,
} from "../../../src/ports";

import { itemsOf, words } from "./conversation-items";

type StatusMessage = Extract<HostMessage, { kind: "session.status" }>;

/** What can reach a conversation: a row, more of the reply it ends with, its agent at work, a question. */
export type Told = "row" | "words" | "working" | "question";

const listeners = new Set<(message: HostMessage) => void>();
const sessionOf = (view: string) => `ses_${view}`;
/** The place of the last thing said, past every place a page holds. */
let sequence = 1_000;

/** A conversation of `messages`, which ends with a reply still being written. */
const pageOf = (messages: number): ConversationItem[] => [
  ...itemsOf(messages),
  { ...replyOf(messages), text: words(1) },
];

const replyOf = (messages: number) =>
  ({
    kind: "agent_message",
    itemId: `item_${messages}`,
    createdAtMs: messages,
    state: "streaming",
  }) as const;

/** A session host whose sessions run, each with a newest page of `messages`. */
const hostOf = (messages: number): SessionHost => ({
  connection: "connected",
  request: async (asked) => {
    const request = typeof asked === "function" ? asked() : asked;
    if (request.kind !== "conversation.range") throw new Error(`not answered: ${request.kind}`);
    const { sessionId } = request;
    const page = { items: pageOf(messages), hasEarlier: false, hasLater: false };
    return { kind: "conversation.page", requestId: "req_page", sessionId, ...page } as HostMessage;
  },
  post: async () => "req_attach",
  send: async () => undefined,
  onMessage: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  onState: () => () => undefined,
});

/** No session host was reached that names its version, so nothing asks it for more than it knows. */
const REPLACEMENT: Pick<HostReplacement, "identity" | "onIdentity"> = {
  identity: null,
  onIdentity: () => () => undefined,
};

/**
 * The conversation `view` of `messages`, as the main area shows it once chosen. `adapters` answer all
 * but its session host.
 */
export function ToldConversation(props: { view: string; messages: number; adapters: Adapters }) {
  const host = hostOf(props.messages);
  const adapters = Object.create(props.adapters, {
    host: { value: host },
    replacement: { value: REPLACEMENT },
  }) as Adapters;
  return (
    <AdaptersProvider value={adapters}>
      <MainView background="native">
        <WorkspaceConversation
          workspaceId={`wsp_${props.view}`}
          sessionId={sessionOf(props.view)}
        />
      </MainView>
    </AdaptersProvider>
  );
}

let following: (() => void) | undefined;

/** Has the app follow what the told sessions' agents do. Its lists are never answered, so they stay. */
function followStatuses(): void {
  following ??= bindWorkspaces({
    client: hostOf(0),
    commands: { run: () => new Promise(() => undefined) },
    lists: { load: () => null, save: () => undefined },
    notifier: { notify: () => undefined },
    text: () => ({ title: "", body: "" }),
    isFocused: () => true,
  });
}

/** Says what the agent of the conversation `view` does, as the session host's status event. */
function agentIs(view: string, status: StatusMessage["status"]): void {
  followStatuses();
  sequence += 1;
  const from = { sessionId: sessionOf(view), sequence };
  const message: StatusMessage = { kind: "session.status", ...from, status };
  flushSync(() => {
    for (const listener of listeners) listener(message);
  });
}

/** Has the conversation `view` of `messages` hear `told`, as its `at`th thing. */
function tell(view: string, messages: number, told: Told, at: number): void {
  const sessionId = sessionOf(view);
  if (told === "working") {
    agentIs(view, "working");
    return;
  }
  sequence += 1;
  const from = { sessionId, sequence };
  const base = { itemId: `item_${messages + at}`, createdAtMs: messages + at, state: "complete" };
  const question = { question: "Which list first?", header: "List", multiSelect: false };
  const options = ["The agents", "The conversations"].map((label) => ({ label, description: "" }));
  const choices = { requestId: "req_which", questions: [{ ...question, options }] };
  const item =
    told === "question"
      ? { ...base, kind: "question", text: question.question, choices }
      : { ...base, kind: "agent_message", text: words(messages + at) };
  const message =
    told === "words"
      ? { kind: "conversation.delta", ...from, itemId: `item_${messages}`, append: words(6) }
      : { kind: "conversation.appended", ...from, items: [item] };
  for (const listener of listeners) listener(message as HostMessage);
}

/** What a driver does with a conversation it speaks for. */
export const toldConversation = { tell, agentIs };
