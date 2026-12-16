// The layout harness's finished turn (Lervo ADE sessions, "The turn summary"). It mounts the real
// `Conversation` inside the turn summaries provider, as the conversation pane does, over one turn
// that took 1m 15s, so `scripts/layout-turn-time.mjs` reads the line at the turn's end when the
// core keeps no summaries and when it could not read one.
import type { ConversationItem, TurnSummary } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { useConversationStore } from "../../src/features/conversation/model/store";
import { Conversation } from "../../src/features/conversation/view/Conversation";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { TurnSummariesProvider } from "../../src/features/conversation/view/TurnSummariesProvider";
import { RequestFailure } from "../../src/ports";

/** The person's message, and the reply that ended the turn 75 seconds later. */
const ITEMS: ConversationItem[] = [
  { kind: "user_message", itemId: "u", createdAtMs: 0, state: "complete", text: "Fix the limit" },
  {
    kind: "agent_message",
    itemId: "a",
    createdAtMs: 75_000,
    state: "complete",
    text: "The limit is fixed.",
  },
];

const LINES = {};
const nothing = () => undefined;

/** How the core answers for the turn: it keeps no summaries, or it fails to read the turn's. */
export type TurnCore = "keeps no summaries" | "fails";

const failing = (): Promise<(TurnSummary | null)[]> =>
  Promise.reject(new RequestFailure("application_unavailable"));

/** Shows the finished turn, with its line under the reply. */
export function turnTime(root: Root, intl: IntlShape, core: TurnCore): void {
  useConversationStore.setState({
    sessionId: "ses_turn_time",
    window: { items: ITEMS, hasEarlier: false, hasLater: false },
    arrived: new Set(),
    grownAt: {},
  });
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <TurnSummariesProvider
          conversation={ITEMS}
          summarize={core === "fails" ? failing : undefined}
        >
          <ToolLinesProvider conversation={LINES}>
            <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
              <Conversation
                onLoadEarlier={nothing}
                onRetryEarlier={nothing}
                onLoadLater={nothing}
                onJumpToLatest={() => Promise.resolve(true)}
                dock={() => null}
              />
            </div>
          </ToolLinesProvider>
        </TurnSummariesProvider>
      </RawIntlProvider>,
    );
  });
}
