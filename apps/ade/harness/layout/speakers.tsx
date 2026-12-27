// The layout harness's room (ADE design patterns, "A run of tool lines"). It lays out one timeline
// of three agents' sessions through the real `roomView`, the rows' own marks and styles, the speaker
// line's place, and the item renderers, so `scripts/layout-speakers.mjs` measures the room each
// change of speaker keeps, wherever it lands, and the room within one speaker's run.
import type { ConversationItem } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { roomView } from "../../src/features/conversation/model/room";
import { SpeakerPlace } from "../../src/features/conversation/view/SpeakerPlace/SpeakerPlace";
import rowStyles from "../../src/features/conversation/view/Conversation/Conversation.module.css";
import { NoticesOver } from "../../src/features/conversation/view/notices-over-context";
import { ConversationItemView } from "../../src/features/conversation/view/ConversationItemView/ConversationItemView";
import { rowMarks } from "../../src/features/conversation/view/conversation-list/row-marks";
import speakerStyles from "../../src/features/conversation/view/SpeakerLineView/SpeakerLineView.module.css";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider/ToolLinesProvider";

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

/**
 * Shows the room's rows in a conversation 560 px wide, each a `data-row` box named by its item and
 * marked `data-change` where its speaker changes. The conversation names the speaker line's class
 * in `data-speaker-line`, so the check finds the line.
 */
export function speakers(root: Root, intl: IntlShape): void {
  const items = ROOM.window.items;
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <ToolLinesProvider conversation={LINES} opened={[]}>
          <NoticesOver value={NONE}>
            <div style={{ width: "560px" }} data-speaker-line={speakerStyles.speaker}>
              {items.map((item, index) => (
                <div
                  key={item.itemId}
                  className={rowStyles.row}
                  style={{ position: "static" }}
                  data-row={item.itemId}
                  data-change={ROOM.changes.has(item.itemId) ? "true" : undefined}
                  {...rowMarks(items, index, NONE)}
                >
                  <SpeakerPlace
                    history={undefined}
                    speaks={ROOM.changes.has(item.itemId)}
                    agentId={ROOM.speakers.get(item.itemId)}
                    item={item}
                  />
                  <ConversationItemView item={item} />
                </div>
              ))}
            </div>
          </NoticesOver>
        </ToolLinesProvider>
      </RawIntlProvider>,
    );
  });
}
