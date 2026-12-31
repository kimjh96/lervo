// The layout harness's room (ADE design patterns, "A run of tool lines"). It lays out one timeline
// of three agents' sessions through the real `roomView`, the rows' own marks, and the real
// rows, so `scripts/layout-speakers.mjs` measures the room each
// change of speaker keeps, wherever it lands, and the room within one speaker's run.
import type { ConversationItem } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { NONE_HELD } from "../../../src/features/conversation/model/held-words";
import { roomView } from "../../../src/features/conversation/model/room";
import { ConversationRow } from "../../../src/features/conversation/view/ConversationRow";
import { rowReads } from "../../../src/features/conversation/view/row-reads";
import { rowMarks } from "../../../src/features/conversation/view/conversation-list/row-marks";
import type { QuestionsView } from "../../../src/features/conversation/view/questions-context";
import { ToolLinesProvider } from "../../../src/features/conversation/view/ToolLinesProvider";

const at = (itemId: string, createdAtMs: number, rest: object) =>
  ({ itemId, createdAtMs, state: "complete", ...rest }) as ConversationItem;
const said = (id: string, ms: number) => at(id, ms, { kind: "agent_message", text: `Said ${id}.` });
const tool = (id: string, ms: number) =>
  at(id, ms, {
    kind: "tool_activity",
    tool: {
      name: "Read",
      status: "succeeded",
      calls: 1,
      detail: { subject: { kind: "path", text: `${id}.ts` } },
    },
  });
const lane = (items: ConversationItem[]) => ({ items, hasEarlier: false, hasLater: false });

/**
 * Ada leads; Ben and Cleo joined. Every way a speaker can change: a run after another speaker's
 * run, a message after a run, a run after a message, and a message after a message; and one
 * speaker's runs of two lines.
 */
const ROOM = roomView(
  lane([
    at("u1", 1_000, { kind: "user_message", text: "Look at the spacing together." }),
    said("ada1", 2_000),
    said("ada2", 9_000),
  ]),
  "agt_Ada",
  [
    {
      agentId: "agt_Ben",
      sessionId: "ses_ben",
      window: lane([tool("ben1", 3_000), tool("ben2", 3_100), said("ben3", 6_000)]),
    },
    {
      agentId: "agt_Cleo",
      sessionId: "ses_cleo",
      window: lane([
        tool("cleo1", 4_000),
        tool("cleo2", 4_100),
        said("cleo3", 5_000),
        said("cleo4", 6_500),
        tool("cleo5", 7_000),
      ]),
    },
  ],
);

const NONE = new Set<string>();
const LINES = {};
const TIMELINE = { ...ROOM, judgments: new Map<string, never>() };
/** The room holds no question with choices. */
const ASKS_NOTHING: QuestionsView = {
  threads: { fates: new Map(), answers: new Map(), waiting: [] },
  askerOf: () => null,
  shown: null,
  show: () => undefined,
  reveal: () => undefined,
  focus: { seq: 0, to: "options" },
};
/** The rows stand in the page's own flow, so nothing places or measures them. */
const unmeasured = () => undefined;

/**
 * Shows the room's rows in a conversation 560 px wide, and says of each, in order, which item it
 * shows and whether its speaker changes there.
 */
export function speakers(root: Root, intl: IntlShape): { row: string; speaks: boolean }[] {
  const items = ROOM.window.items;
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <ToolLinesProvider conversation={LINES} opened={[]}>
          <div style={{ width: "560px" }}>
            {items.map((item, index) => (
              <ConversationRow
                key={item.itemId}
                row={item.itemId}
                item={item}
                at={index}
                lies="flow"
                fromFlow={undefined}
                measure={unmeasured}
                marks={rowMarks(items, index, NONE)}
                arrived={false}
                opens={false}
                lineOpens={false}
                reads={rowReads(item, TIMELINE, NONE, NONE_HELD, ASKS_NOTHING)}
                history={0}
                queued={false}
                leads={false}
                lead={undefined}
              />
            ))}
          </div>
        </ToolLinesProvider>
      </RawIntlProvider>,
    );
  });
  return items.map(({ itemId }) => ({ row: itemId, speaks: ROOM.changes.has(itemId) }));
}
