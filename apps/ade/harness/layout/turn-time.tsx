// The layout harness's finished turn (Lervo ADE sessions, "The turn summary"). It mounts the real
// `Conversation` inside the turn summaries provider, as the conversation pane does, over one turn
// that took 1m 15s, so `scripts/layout-turn-time.mjs` reads the line at the turn's end when the
// core keeps no summaries and when it could not read one, and whether the line fades in when the
// turn ends live and shows at once when a page after the window brings its end (ADE motion,
// principle 8).
import type { ConversationItem, TurnSummary } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { useConversationStore } from "../../src/features/conversation/model/store";
import { applyAppended, applyPage } from "../../src/features/conversation/model/window";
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
  showTurn(root, intl, { items: ITEMS, hasEarlier: false, hasLater: false }, core, false);
}

/** How the turn's end comes: live at the conversation's end, or with a page after the window. */
export type TurnEnding = "live" | "later page";

/** The session host's mark where the agent stopped. */
const ENDED: ConversationItem = {
  kind: "lervo_notice",
  itemId: "e",
  createdAtMs: 75_001,
  state: "complete",
  code: "turn_ended",
  parameters: {},
};

/**
 * Shows the turn before its end is known: the agent still works, or the window ends before the
 * live end. The returned call brings the end the way `how` names.
 */
export function turnEnding(root: Root, intl: IntlShape, how: TurnEnding): () => void {
  const later = how === "later page";
  showTurn(
    root,
    intl,
    { items: ITEMS, hasEarlier: false, hasLater: later },
    "keeps no summaries",
    !later,
  );
  return () =>
    useConversationStore.setState(({ window }) => ({
      window: later
        ? applyPage(window, { items: [ENDED], hasEarlier: false, hasLater: false }, "after")
        : applyAppended(window, [ENDED]),
    }));
}

function showTurn(
  root: Root,
  intl: IntlShape,
  window: { items: ConversationItem[]; hasEarlier: boolean; hasLater: boolean },
  core: TurnCore,
  turnOpen: boolean,
): void {
  useConversationStore.setState({
    sessionId: "ses_turn_time",
    window,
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
                turnOpen={turnOpen}
              />
            </div>
          </ToolLinesProvider>
        </TurnSummariesProvider>
      </RawIntlProvider>,
    );
  });
}
