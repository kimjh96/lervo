import type { ConversationItem } from "@lervo/session-host-contract";
import type { ComponentType } from "react";

import { PeerMessage } from "../PeerMessage/PeerMessage";
import { useGrownText } from "../window-rows";
import { ToolLine } from "../ToolLine/ToolLine";
import { UserMessage } from "../UserMessage/UserMessage";
import { AgentMessage } from "../AgentMessage/AgentMessage";
import { QuestionMessage } from "../QuestionMessage/QuestionMessage";
import { LervoNotice } from "../LervoNotice/LervoNotice";

type Renderer<Kind extends ConversationItem["kind"]> = ComponentType<{
  item: Extract<ConversationItem, { kind: Kind }>;
}>;

/**
 * The renderer of each item kind. A new kind adds a schema entry and a renderer here; the list
 * code does not change (ADE convention, "Extensibility and flexibility").
 */
const renderers: { [Kind in ConversationItem["kind"]]: Renderer<Kind> } = {
  user_message: UserMessage,
  agent_message: AgentMessage,
  question: QuestionMessage,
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
