import { ListRow, useArrivals, useDepartingInPlace } from "@lervo/ui";

import { AgentConversation } from "../AgentConversation/AgentConversation";

type Conversation = { workspaceId: string; title?: string | null; branch: string };

const conversationKey = (workspace: Conversation) => workspace.workspaceId;

/**
 * The agent's conversations in its profile: one it joins while the profile is open arrives with
 * its space, and one it leaves or that is removed fades out where it was (ADE motion, "Coming and
 * going").
 */
export function AgentConversations<T extends Conversation>(props: {
  conversations: readonly T[];
  onSelect: (workspaceId: string) => void;
}) {
  const shown = useDepartingInPlace(props.conversations, conversationKey);
  const arrives = useArrivals(props.conversations, conversationKey);
  return shown.map(({ item: workspace, leaving }) => (
    <AgentConversation
      key={workspace.workspaceId}
      arrived={arrives(workspace.workspaceId)}
      leaving={leaving}
    >
      <ListRow
        current={false}
        onClick={() => props.onSelect(workspace.workspaceId)}
        label={workspace.title ?? workspace.branch}
      />
    </AgentConversation>
  ));
}
